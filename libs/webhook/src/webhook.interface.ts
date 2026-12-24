import { DismissibleItemDto } from '@dismissible/nestjs-item';

/**
 * Injection token for the webhook provider.
 */
export const DISMISSIBLE_WEBHOOK_ADAPTER = Symbol('DISMISSIBLE_WEBHOOK_ADAPTER');

/**
 * The events a webhook can be sent for. These match the event names emitted by the core library.
 */
export type WebhookEventType =
  | 'dismissible.item.created'
  | 'dismissible.item.retrieved'
  | 'dismissible.item.dismissed'
  | 'dismissible.item.restored';

/**
 * The payload sent to webhook receivers.
 */
export interface IWebhookPayload {
  /** Unique to this event and the same on every delivery attempt, so receivers can deduplicate */
  id: string;

  type: WebhookEventType;

  /** When the event happened, as an ISO 8601 string */
  occurredAt: string;

  data: {
    itemId: string;
    userId: string;

    /** The state of the item after the event */
    item: DismissibleItemDto;

    /** The state of the item before the event, for dismissed and restored items */
    previousItem?: DismissibleItemDto;
  };
}

/**
 * Interface for webhook providers.
 */
export interface IDismissibleWebhook {
  /**
   * Hand over an event for delivery. Called for every event, so implementations decide which
   * ones to send. The caller does not wait for the returned promise.
   * @param payload The event to deliver
   */
  emit(payload: IWebhookPayload): Promise<void>;
}
