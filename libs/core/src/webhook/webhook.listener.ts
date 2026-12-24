import { randomUUID } from 'crypto';
import { Inject, Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { DISMISSIBLE_LOGGER, IDismissibleLogger } from '@dismissible/nestjs-logger';
import {
  DISMISSIBLE_WEBHOOK_ADAPTER,
  IDismissibleWebhook,
  IWebhookPayload,
  WebhookEventType,
} from '@dismissible/nestjs-webhook';
import {
  DismissibleEvents,
  ItemCreatedEvent,
  ItemDismissedEvent,
  ItemRestoredEvent,
  ItemRetrievedEvent,
} from '../events';
import { DISMISSIBLE_DATE_SERVICE, IDateService } from '../utils/date/date.service.interface';

/**
 * Forwards dismissible events to the webhook adapter.
 */
@Injectable()
export class WebhookListener {
  constructor(
    @Inject(DISMISSIBLE_WEBHOOK_ADAPTER) private readonly webhook: IDismissibleWebhook,
    @Inject(DISMISSIBLE_DATE_SERVICE) private readonly dateService: IDateService,
    @Inject(DISMISSIBLE_LOGGER) private readonly logger: IDismissibleLogger,
  ) {}

  @OnEvent(DismissibleEvents.ITEM_CREATED)
  async onCreated(event: ItemCreatedEvent): Promise<void> {
    await this.emit(DismissibleEvents.ITEM_CREATED, event);
  }

  @OnEvent(DismissibleEvents.ITEM_RETRIEVED)
  async onRetrieved(event: ItemRetrievedEvent): Promise<void> {
    await this.emit(DismissibleEvents.ITEM_RETRIEVED, event);
  }

  @OnEvent(DismissibleEvents.ITEM_DISMISSED)
  async onDismissed(event: ItemDismissedEvent): Promise<void> {
    await this.emit(DismissibleEvents.ITEM_DISMISSED, event, event.previousItem);
  }

  @OnEvent(DismissibleEvents.ITEM_RESTORED)
  async onRestored(event: ItemRestoredEvent): Promise<void> {
    await this.emit(DismissibleEvents.ITEM_RESTORED, event, event.previousItem);
  }

  private async emit(
    type: WebhookEventType,
    event: ItemCreatedEvent,
    previousItem?: IWebhookPayload['data']['previousItem'],
  ): Promise<void> {
    // The request context is left out on purpose, as it holds the caller's credentials
    const payload: IWebhookPayload = {
      id: randomUUID(),
      type,
      occurredAt: this.dateService.toIso(this.dateService.getNow()),
      data: { itemId: event.id, userId: event.userId, item: event.item, previousItem },
    };

    try {
      await this.webhook.emit(payload);
    } catch (error) {
      this.logger.error('Webhook adapter failed', {
        id: payload.id,
        type,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}
