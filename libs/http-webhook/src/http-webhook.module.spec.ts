import { DynamicModule } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { LoggerModule, NullLogger } from '@dismissible/nestjs-logger';
import { DISMISSIBLE_WEBHOOK_ADAPTER } from '@dismissible/nestjs-webhook';
import { HttpWebhookAdapter } from './http-webhook.adapter';
import { HttpWebhookModule } from './http-webhook.module';

const OPTIONS = { url: 'http://localhost/hook', secret: 'secret' };

describe('HttpWebhookModule', () => {
  const getAdapter = async (webhookModule: DynamicModule) => {
    const app = await Test.createTestingModule({
      imports: [LoggerModule.forRoot({ logger: NullLogger }), webhookModule],
    }).compile();
    return app.get(DISMISSIBLE_WEBHOOK_ADAPTER);
  };

  it('should provide the adapter from options', async () => {
    expect(await getAdapter(HttpWebhookModule.forRoot(OPTIONS))).toBeInstanceOf(HttpWebhookAdapter);
  });

  it('should provide the adapter from a factory with injected dependencies', async () => {
    const TOKEN = 'WEBHOOK_SECRET';
    const secretModule: DynamicModule = {
      module: class SecretModule {},
      providers: [{ provide: TOKEN, useValue: OPTIONS.secret }],
      exports: [TOKEN],
    };

    const adapter = await getAdapter(
      HttpWebhookModule.forRootAsync({
        imports: [secretModule],
        inject: [TOKEN],
        useFactory: async (secret: string) => ({ ...OPTIONS, secret }),
      }),
    );

    expect(adapter).toBeInstanceOf(HttpWebhookAdapter);
  });
});
