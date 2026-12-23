<p align="center">
  <a href="https://dismissible.io" target="_blank"><img src="https://raw.githubusercontent.com/DismissibleIo/dismissible-api/main/docs/images/dismissible_logo.png" width="120" alt="Dismissible" /></a>
</p>

<p align="center">Never Show The Same Thing Twice!</p>
<p align="center">
  <a href="https://www.npmjs.com/package/@dismissible/nestjs-http-webhook" target="_blank"><img src="https://img.shields.io/npm/v/@dismissible/nestjs-http-webhook.svg" alt="NPM Version" /></a>
  <a href="https://github.com/dismissibleio/dismissible-api/blob/main/LICENSE" target="_blank"><img src="https://img.shields.io/npm/l/@dismissible/nestjs-http-webhook.svg" alt="Package License" /></a>
  <a href="https://www.npmjs.com/package/@dismissible/nestjs-http-webhook" target="_blank"><img src="https://img.shields.io/npm/dm/@dismissible/nestjs-http-webhook.svg" alt="NPM Downloads" /></a>
  <a href="https://github.com/dismissibleio/dismissible-api" target="_blank"><img alt="GitHub Actions Workflow Status" src="https://img.shields.io/github/actions/workflow/status/dismissibleio/dismissible-api/release.yml"></a>
  <a href="https://paypal.me/joshstuartx" target="_blank"><img src="https://img.shields.io/badge/Donate-PayPal-ff3f59.svg"/></a>
</p>

Dismissible manages the state of your UI elements across sessions, so your users see what matters, once! No more onboarding messages reappearing on every tab, no more notifications haunting users across devices. Dismissible syncs dismissal state everywhere, so every message is intentional, never repetitive.

# @dismissible/nestjs-http-webhook

Sends Dismissible events to an HTTP endpoint, signed with HMAC-SHA256.

## Installation

```bash
npm install @dismissible/nestjs-http-webhook
```

## Getting Started

```typescript
import { Module } from '@nestjs/common';
import { DismissibleModule } from '@dismissible/nestjs-core';
import { HttpWebhookModule } from '@dismissible/nestjs-http-webhook';

@Module({
  imports: [
    DismissibleModule.forRoot({
      webhook: HttpWebhookModule.forRoot({
        url: 'https://example.com/webhooks/dismissible',
        secret: process.env.WEBHOOK_SECRET,
      }),
    }),
  ],
})
export class AppModule {}
```

Use `HttpWebhookModule.forRootAsync({ imports, inject, useFactory })` when the options come from another provider.

### Configuration Options

- `url` (required): The `http` or `https` endpoint that events are sent to
- `secret` (required): The key used to sign requests. Use a long random string
- `events` (optional): The events to send (default: `create`, `dismiss` and `restore`)

| Event       | Payload `type`               | Sent when                                          |
| ----------- | ---------------------------- | -------------------------------------------------- |
| `create`    | `dismissible.item.created`   | A new item is created                              |
| `retrieved` | `dismissible.item.retrieved` | An existing item is read, once per item in a batch |
| `dismiss`   | `dismissible.item.dismissed` | An item is dismissed                               |
| `restore`   | `dismissible.item.restored`  | A dismissed item is restored                       |

## Payload

```json
{
  "id": "0b9f1c1e-6a0e-4a53-9d0c-0a4f5a6d8f0e",
  "type": "dismissible.item.dismissed",
  "occurredAt": "2024-01-15T12:00:00.000Z",
  "data": {
    "itemId": "welcome-banner",
    "userId": "user-123",
    "item": {
      "id": "welcome-banner",
      "userId": "user-123",
      "createdAt": "2024-01-15T10:30:00.000Z",
      "dismissedAt": "2024-01-15T12:00:00.000Z"
    },
    "previousItem": {
      "id": "welcome-banner",
      "userId": "user-123",
      "createdAt": "2024-01-15T10:30:00.000Z"
    }
  }
}
```

`previousItem` is only present for `dismissible.item.dismissed` and `dismissible.item.restored`.

## Verifying Signatures

Each request has two headers:

- `X-Dismissible-Timestamp`: When the request was signed, in Unix seconds
- `X-Dismissible-Signature`: `sha256=` followed by the hex HMAC-SHA256 of `{timestamp}.{body}`

Verify against the raw body, before parsing it, and reject old timestamps to prevent replays:

```typescript
import { createHmac, timingSafeEqual } from 'crypto';

function isValid(rawBody: string, timestamp: string, signature: string, secret: string): boolean {
  const age = Math.abs(Date.now() / 1000 - Number(timestamp));
  if (!(age < 300)) {
    return false;
  }

  const hmac = createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex');
  const expected = Buffer.from(`sha256=${hmac}`);
  const actual = Buffer.from(signature);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
```

## Delivery

Respond with any `2xx` status within 5 seconds to accept a webhook.

- **Retries:** Network errors, timeouts, `429` and `5xx` responses are tried up to 3 times in total, waiting up to 1 and then 2 seconds. Other responses, including redirects, are not retried. Failures are logged as errors.
- **Duplicates:** An event can arrive more than once, for example if your response is lost. The `id` is the same each time, so use it to ignore duplicates.
- **Ordering:** Events can arrive out of order. Compare `occurredAt` if order matters.
- **Best-effort:** Pending webhooks are held in memory, so they are lost if the process crashes. At most 10 are sent at a time and 1,000 can wait. Beyond that, new events are dropped and logged.
- **Shutdown:** Pending webhooks get up to 5 seconds to be delivered. This needs `app.enableShutdownHooks()`, which `DismissibleNestFactory` calls for you.

## License

MIT
