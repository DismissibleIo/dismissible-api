import { createHmac } from 'crypto';
import { setTimeout as sleep } from 'timers/promises';
import { Inject, Injectable, OnApplicationShutdown } from '@nestjs/common';
import { DISMISSIBLE_LOGGER, IDismissibleLogger } from '@dismissible/nestjs-logger';
import {
  IDismissibleWebhook,
  IWebhookPayload,
  WebhookEventType,
} from '@dismissible/nestjs-webhook';
import {
  DEFAULT_HTTP_WEBHOOK_EVENTS,
  DISMISSIBLE_HTTP_WEBHOOK_CONFIG,
  HttpWebhookConfig,
  HttpWebhookEvent,
} from './http-webhook.config';

export const SIGNATURE_HEADER = 'X-Dismissible-Signature';
export const TIMESTAMP_HEADER = 'X-Dismissible-Timestamp';

const MAX_ATTEMPTS = 3;
const REQUEST_TIMEOUT_MS = 5000;
const RETRY_DELAY_MS = 1000;
const MAX_CONCURRENT = 10;
const MAX_QUEUED = 1000;
const SHUTDOWN_TIMEOUT_MS = 5000;

const EVENT_BY_TYPE: Record<WebhookEventType, HttpWebhookEvent> = {
  'dismissible.item.created': HttpWebhookEvent.CREATE,
  'dismissible.item.retrieved': HttpWebhookEvent.RETRIEVED,
  'dismissible.item.dismissed': HttpWebhookEvent.DISMISS,
  'dismissible.item.restored': HttpWebhookEvent.RESTORE,
};

interface IDelivery {
  id: string;
  type: WebhookEventType;
  body: string;
}

interface IDeliveryFailure {
  reason: string;
  retryable: boolean;
}

/**
 * Sends events to an HTTP endpoint, signed with HMAC-SHA256.
 *
 * Deliveries wait in memory, so `emit` never waits for the endpoint. Delivery is best-effort:
 * events are lost if the process crashes, the queue is full, or every attempt fails.
 */
@Injectable()
export class HttpWebhookAdapter implements IDismissibleWebhook, OnApplicationShutdown {
  private readonly events: Set<HttpWebhookEvent>;
  private readonly queue: IDelivery[] = [];
  private readonly active = new Set<Promise<void>>();
  private stopped = false;

  constructor(
    @Inject(DISMISSIBLE_HTTP_WEBHOOK_CONFIG) private readonly config: HttpWebhookConfig,
    @Inject(DISMISSIBLE_LOGGER) private readonly logger: IDismissibleLogger,
  ) {
    // Only the API app validates this config. Options passed to `forRoot` or `forRootAsync` arrive
    // unchecked, and an empty key still signs, so anyone could forge the signatures.
    if (!config.secret) {
      throw new Error('A webhook secret is required to sign webhook requests.');
    }
    this.events = new Set(config.events ?? DEFAULT_HTTP_WEBHOOK_EVENTS);
  }

  async emit(payload: IWebhookPayload): Promise<void> {
    const { id, type } = payload;

    if (!this.events.has(EVENT_BY_TYPE[type])) {
      return;
    }

    if (this.stopped || this.queue.length >= MAX_QUEUED) {
      this.logger.error('Webhook dropped', {
        id,
        type,
        reason: this.stopped ? 'shutting down' : 'queue is full',
      });
      return;
    }

    // Serialized now, because the item may change before the webhook is sent
    this.queue.push({ id, type, body: JSON.stringify(payload) });
    this.startDeliveries();
  }

  /**
   * Gives pending webhooks a moment to be delivered. Runs once the HTTP server has closed, so
   * no new events are expected.
   */
  async onApplicationShutdown(): Promise<void> {
    const timeout = new AbortController();
    await Promise.race([
      this.drain(),
      sleep(SHUTDOWN_TIMEOUT_MS, undefined, { signal: timeout.signal }).catch(() => undefined),
    ]);
    timeout.abort();
    this.stopped = true;

    const undelivered = this.active.size + this.queue.length;
    if (undelivered > 0) {
      this.queue.length = 0;
      this.logger.error('Shut down with undelivered webhooks', { undelivered });
    }
  }

  private async drain(): Promise<void> {
    while (this.active.size > 0) {
      await Promise.all(this.active);
    }
  }

  private startDeliveries(): void {
    while (this.active.size < MAX_CONCURRENT) {
      const next = this.queue.shift();
      if (!next) {
        return;
      }

      const delivery = this.deliver(next).finally(() => {
        this.active.delete(delivery);
        this.startDeliveries();
      });
      this.active.add(delivery);
    }
  }

  private async deliver(delivery: IDelivery): Promise<void> {
    const { id, type } = delivery;

    for (let attempt = 1; !this.stopped; attempt++) {
      const failure = await this.send(delivery);

      if (!failure) {
        this.logger.debug('Webhook delivered', { id, type, attempt });
        return;
      }

      if (!failure.retryable || attempt === MAX_ATTEMPTS) {
        this.logger.error('Webhook delivery failed', {
          id,
          type,
          attempts: attempt,
          reason: failure.reason,
        });
        return;
      }

      this.logger.debug('Retrying webhook', { id, type, attempt, reason: failure.reason });

      // Doubles each time, and is randomized so that failed deliveries do not retry in step
      const delay = RETRY_DELAY_MS * 2 ** (attempt - 1);
      await sleep(delay * (0.5 + Math.random() / 2));
    }
  }

  /**
   * Makes one delivery attempt.
   * @returns Why it failed, or null if it was delivered
   */
  private async send({ body }: IDelivery): Promise<IDeliveryFailure | null> {
    // Signed per attempt, so that a retry is not rejected for having an old timestamp
    const timestamp = Math.floor(Date.now() / 1000).toString();

    try {
      const response = await fetch(this.config.url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          [TIMESTAMP_HEADER]: timestamp,
          [SIGNATURE_HEADER]: `sha256=${this.sign(timestamp, body)}`,
        },
        body,
        redirect: 'manual',
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });

      // Releases the connection. The outcome is already known, so a failure here is irrelevant.
      await response.body?.cancel().catch(() => undefined);

      if (response.ok) {
        return null;
      }

      return {
        reason: `Endpoint responded with status ${response.status}`,
        retryable: response.status === 429 || response.status >= 500,
      };
    } catch (error) {
      return { reason: describeError(error), retryable: true };
    }
  }

  private sign(timestamp: string, body: string): string {
    return createHmac('sha256', this.config.secret).update(`${timestamp}.${body}`).digest('hex');
  }
}

/** fetch reports every network error as "fetch failed", with the actual error as its cause */
function describeError(error: unknown): string {
  const { cause, message } = error as { cause?: { code?: string }; message?: string };
  return cause?.code ?? message ?? String(error);
}
