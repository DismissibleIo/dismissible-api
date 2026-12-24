import { DynamicModule, Module, Type } from '@nestjs/common';
import { DISMISSIBLE_WEBHOOK_ADAPTER, IDismissibleWebhook } from './webhook.interface';
import { NullWebhookAdapter } from './null-webhook.adapter';

export type IDismissibleWebhookModuleOptions = {
  webhook?: Type<IDismissibleWebhook> | DynamicModule;
};

@Module({
  providers: [
    NullWebhookAdapter,
    {
      provide: DISMISSIBLE_WEBHOOK_ADAPTER,
      useExisting: NullWebhookAdapter,
    },
  ],
  exports: [DISMISSIBLE_WEBHOOK_ADAPTER],
})
export class WebhookModule {}
