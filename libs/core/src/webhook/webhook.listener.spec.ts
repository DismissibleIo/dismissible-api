import { Injectable, Module } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { DISMISSIBLE_LOGGER, IDismissibleLogger, NullLogger } from '@dismissible/nestjs-logger';
import {
  DISMISSIBLE_WEBHOOK_ADAPTER,
  IDismissibleWebhook,
  IWebhookPayload,
} from '@dismissible/nestjs-webhook';
import { DismissibleModule } from '../dismissible.module';
import { DISMISSIBLE_SERVICE, IDismissibleService } from '../core';
import { createTestContext } from '../testing/factories';

@Injectable()
class RecordingWebhook implements IDismissibleWebhook {
  readonly payloads: IWebhookPayload[] = [];
  behaviour: () => Promise<void> = async () => undefined;

  emit(payload: IWebhookPayload): Promise<void> {
    this.payloads.push(payload);
    return this.behaviour();
  }
}

@Module({
  providers: [
    RecordingWebhook,
    { provide: DISMISSIBLE_WEBHOOK_ADAPTER, useExisting: RecordingWebhook },
  ],
  exports: [DISMISSIBLE_WEBHOOK_ADAPTER],
})
class RecordingWebhookModule {}

describe('WebhookListener', () => {
  let app: TestingModule;
  let service: IDismissibleService;
  let webhook: RecordingWebhook;

  beforeEach(async () => {
    app = await Test.createTestingModule({
      imports: [
        DismissibleModule.forRoot({
          logger: NullLogger,
          webhook: { module: RecordingWebhookModule },
          controllers: [],
        }),
      ],
    }).compile();
    await app.init();
    service = app.get(DISMISSIBLE_SERVICE);
    webhook = app.get(DISMISSIBLE_WEBHOOK_ADAPTER);
  });

  afterEach(async () => {
    await app.close();
  });

  it('should emit a payload for every operation', async () => {
    await service.getOrCreate('item', 'user');
    await service.getOrCreate('item', 'user');
    const dismissed = await service.dismiss('item', 'user');
    const restored = await service.restore('item', 'user');

    expect(webhook.payloads.map(({ type }) => type)).toEqual([
      'dismissible.item.created',
      'dismissible.item.retrieved',
      'dismissible.item.dismissed',
      'dismissible.item.restored',
    ]);
    const [created, retrieved, dismiss, restore] = webhook.payloads;
    expect(created.data).toMatchObject({ itemId: 'item', userId: 'user', item: { id: 'item' } });
    expect(created.data.previousItem).toBeUndefined();
    expect(retrieved.data.previousItem).toBeUndefined();
    expect(dismiss.data).toMatchObject(dismissed);
    expect(restore.data).toMatchObject(restored);
    expect(new Set(webhook.payloads.map(({ id }) => id)).size).toBe(4);
    expect(new Date(created.occurredAt).toISOString()).toBe(created.occurredAt);
  });

  it('should emit a payload for each item in a batch', async () => {
    await service.batchGetOrCreate(['item1', 'item2'], 'user');

    expect(webhook.payloads.map(({ data }) => data.itemId)).toEqual(['item1', 'item2']);
  });

  it('should not expose the request context', async () => {
    const context = createTestContext({ headers: { authorization: 'Bearer caller-token' } });

    await service.getOrCreate('item', 'user', context);

    expect(JSON.stringify(webhook.payloads)).not.toContain('caller-token');
    expect(Object.keys(webhook.payloads[0].data)).not.toContain('context');
  });

  it('should not wait for the adapter', async () => {
    webhook.behaviour = () => new Promise(() => undefined);

    await expect(service.getOrCreate('item', 'user')).resolves.toMatchObject({ created: true });
    expect(webhook.payloads).toHaveLength(1);
  });

  it.each([
    ['rejects', () => Promise.reject(new Error('adapter failed'))],
    [
      'throws',
      () => {
        throw new Error('adapter failed');
      },
    ],
  ])('should log the error when the adapter %s', async (_name, behaviour) => {
    const logger = app.get<IDismissibleLogger>(DISMISSIBLE_LOGGER);
    const errorSpy = jest.spyOn(logger, 'error');
    webhook.behaviour = behaviour;

    await expect(service.getOrCreate('item', 'user')).resolves.toMatchObject({ created: true });
    await new Promise((resolve) => setImmediate(resolve));

    expect(errorSpy).toHaveBeenCalledWith(
      'Webhook adapter failed',
      expect.objectContaining({ type: 'dismissible.item.created', error: 'adapter failed' }),
    );
  });
});
