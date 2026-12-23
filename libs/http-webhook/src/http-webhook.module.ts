import { DynamicModule, InjectionToken, Module, ModuleMetadata, Provider } from '@nestjs/common';
import { DISMISSIBLE_WEBHOOK_ADAPTER } from '@dismissible/nestjs-webhook';
import { HttpWebhookAdapter } from './http-webhook.adapter';
import { DISMISSIBLE_HTTP_WEBHOOK_CONFIG, HttpWebhookConfig } from './http-webhook.config';

export type HttpWebhookModuleOptions = HttpWebhookConfig;

export interface HttpWebhookModuleAsyncOptions extends Pick<ModuleMetadata, 'imports'> {
  inject?: InjectionToken[];
  useFactory: (...args: unknown[]) => HttpWebhookModuleOptions | Promise<HttpWebhookModuleOptions>;
}

@Module({})
export class HttpWebhookModule {
  static forRoot(options: HttpWebhookModuleOptions): DynamicModule {
    return this.create({ provide: DISMISSIBLE_HTTP_WEBHOOK_CONFIG, useValue: options });
  }

  static forRootAsync(options: HttpWebhookModuleAsyncOptions): DynamicModule {
    return this.create(
      {
        provide: DISMISSIBLE_HTTP_WEBHOOK_CONFIG,
        useFactory: options.useFactory,
        inject: options.inject ?? [],
      },
      options.imports,
    );
  }

  private static create(config: Provider, imports: ModuleMetadata['imports'] = []): DynamicModule {
    return {
      module: HttpWebhookModule,
      imports,
      providers: [
        config,
        HttpWebhookAdapter,
        { provide: DISMISSIBLE_WEBHOOK_ADAPTER, useExisting: HttpWebhookAdapter },
      ],
      exports: [DISMISSIBLE_WEBHOOK_ADAPTER],
    };
  }
}
