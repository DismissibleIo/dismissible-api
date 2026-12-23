<p align="center">
  <a href="https://dismissible.io" target="_blank"><img src="https://raw.githubusercontent.com/DismissibleIo/dismissible-api/main/docs/images/dismissible_logo.png" width="120" alt="Dismissible" /></a>
</p>

<p align="center">Never Show The Same Thing Twice!</p>
<p align="center">
  <a href="https://www.npmjs.com/package/@dismissible/nestjs-webhook" target="_blank"><img src="https://img.shields.io/npm/v/@dismissible/nestjs-webhook.svg" alt="NPM Version" /></a>
  <a href="https://github.com/dismissibleio/dismissible-api/blob/main/LICENSE" target="_blank"><img src="https://img.shields.io/npm/l/@dismissible/nestjs-webhook.svg" alt="Package License" /></a>
  <a href="https://www.npmjs.com/package/@dismissible/nestjs-webhook" target="_blank"><img src="https://img.shields.io/npm/dm/@dismissible/nestjs-webhook.svg" alt="NPM Downloads" /></a>
  <a href="https://github.com/dismissibleio/dismissible-api" target="_blank"><img alt="GitHub Actions Workflow Status" src="https://img.shields.io/github/actions/workflow/status/dismissibleio/dismissible-api/release.yml"></a>
  <a href="https://paypal.me/joshstuartx" target="_blank"><img src="https://img.shields.io/badge/Donate-PayPal-ff3f59.svg"/></a>
</p>

Dismissible manages the state of your UI elements across sessions, so your users see what matters, once! No more onboarding messages reappearing on every tab, no more notifications haunting users across devices. Dismissible syncs dismissal state everywhere, so every message is intentional, never repetitive.

# @dismissible/nestjs-webhook

Webhook interface and null adapter for the Dismissible system.

## Overview

This library provides:

- `IDismissibleWebhook` - Interface that all webhook adapters must implement
- `NullWebhookAdapter` - No-op implementation, used when no webhook is configured
- `IWebhookPayload` - The payload that adapters receive

To send events to an HTTP endpoint, use [@dismissible/nestjs-http-webhook](https://www.npmjs.com/package/@dismissible/nestjs-http-webhook).

## Installation

```bash
npm install @dismissible/nestjs-webhook
```

## Implementing a Custom Webhook Adapter

`emit` is called for every event, including `dismissible.item.retrieved`, so ignore the ones you do not need. Operations do not wait for the returned promise, and errors are logged.

```typescript
import { Injectable, Module } from '@nestjs/common';
import { DismissibleModule } from '@dismissible/nestjs-core';
import {
  DISMISSIBLE_WEBHOOK_ADAPTER,
  IDismissibleWebhook,
  IWebhookPayload,
} from '@dismissible/nestjs-webhook';

@Injectable()
export class QueueWebhookAdapter implements IDismissibleWebhook {
  async emit(payload: IWebhookPayload): Promise<void> {
    if (payload.type === 'dismissible.item.dismissed') {
      // Send it to your queue
    }
  }
}

@Module({
  providers: [
    QueueWebhookAdapter,
    { provide: DISMISSIBLE_WEBHOOK_ADAPTER, useExisting: QueueWebhookAdapter },
  ],
  exports: [DISMISSIBLE_WEBHOOK_ADAPTER],
})
export class QueueWebhookModule {}

@Module({
  imports: [DismissibleModule.forRoot({ webhook: { module: QueueWebhookModule } })],
})
export class AppModule {}
```

## License

MIT
