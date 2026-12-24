import { DismissibleItemFactory } from '@dismissible/nestjs-item';
import { NullWebhookAdapter } from './null-webhook.adapter';

describe('NullWebhookAdapter', () => {
  it('should accept events without doing anything', async () => {
    const item = new DismissibleItemFactory().create({
      id: 'item1',
      userId: 'user1',
      createdAt: new Date(),
    });

    await expect(
      new NullWebhookAdapter().emit({
        id: 'event1',
        type: 'dismissible.item.created',
        occurredAt: new Date().toISOString(),
        data: { itemId: 'item1', userId: 'user1', item },
      }),
    ).resolves.toBeUndefined();
  });
});
