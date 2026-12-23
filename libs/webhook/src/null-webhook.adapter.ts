import { IDismissibleWebhook, IWebhookPayload } from './webhook.interface';

/**
 * Null webhook adapter that performs no operations.
 * Used when no webhook is configured.
 */
export class NullWebhookAdapter implements IDismissibleWebhook {
  async emit(_payload: IWebhookPayload): Promise<void> {
    // No-op
  }
}
