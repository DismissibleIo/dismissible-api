import { createHmac } from 'crypto';
import { createServer, IncomingHttpHeaders, Server } from 'http';
import { AddressInfo } from 'net';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { DISMISSIBLE_WEBHOOK_ADAPTER, NullWebhookAdapter } from '@dismissible/nestjs-webhook';
import { createStackApp } from '../stack/stack';

const SECRET = 'e2e-secret';
const ITEM_PATH = '/v1/users/webhook-user/items/webhook-item';

type ReceivedWebhook = { headers: IncomingHttpHeaders; body: string };

describe('Webhook', () => {
  let app: INestApplication | undefined;
  let server: Server;
  let url: string;
  let received: ReceivedWebhook[];
  let status: number | null;

  const createApp = (env: NodeJS.ProcessEnv) => createStackApp('memory', 'none', env);

  const closeApp = async () => {
    await app?.close();
    app = undefined;
  };

  const runEveryOperation = async (runningApp: INestApplication) => {
    const http = runningApp.getHttpServer();
    await request(http).get(ITEM_PATH).set('authorization', 'Bearer caller-token').expect(200);
    await request(http).get(ITEM_PATH).expect(200);
    await request(http).delete(ITEM_PATH).expect(200);
    await request(http).post(ITEM_PATH).expect(201);
  };

  const receivedTypes = () => received.map(({ body }) => JSON.parse(body).type).sort();

  beforeEach(async () => {
    received = [];
    status = 200;
    server = createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => (body += chunk));
      req.on('end', () => {
        received.push({ headers: req.headers, body });
        if (status !== null) {
          res.writeHead(status).end();
        }
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/hook`;
  });

  afterEach(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await closeApp();
  });

  it('should send signed webhooks for the default events, flushing them on shutdown', async () => {
    app = await createApp({ DISMISSIBLE_WEBHOOK_URL: url, DISMISSIBLE_WEBHOOK_SECRET: SECRET });

    await runEveryOperation(app);
    await closeApp();

    expect(receivedTypes()).toEqual([
      'dismissible.item.created',
      'dismissible.item.dismissed',
      'dismissible.item.restored',
    ]);
    for (const { headers, body } of received) {
      const signature = createHmac('sha256', SECRET)
        .update(`${headers['x-dismissible-timestamp']}.${body}`)
        .digest('hex');
      expect(headers['x-dismissible-signature']).toBe(`sha256=${signature}`);
      expect(body).not.toContain('caller-token');
    }

    const dismissed = received
      .map(({ body }) => JSON.parse(body))
      .find(({ type }) => type === 'dismissible.item.dismissed');
    expect(dismissed.data).toMatchObject({ itemId: 'webhook-item', userId: 'webhook-user' });
    expect(dismissed.data.item.dismissedAt).toEqual(expect.any(String));
    expect(dismissed.data.previousItem.dismissedAt).toBeUndefined();
  });

  it('should only send the configured events', async () => {
    app = await createApp({
      DISMISSIBLE_WEBHOOK_URL: url,
      DISMISSIBLE_WEBHOOK_SECRET: SECRET,
      DISMISSIBLE_WEBHOOK_EVENTS: 'retrieved, dismiss',
    });

    await runEveryOperation(app);
    await closeApp();

    expect(receivedTypes()).toEqual(['dismissible.item.dismissed', 'dismissible.item.retrieved']);
  });

  it.each([
    ['never answers', null],
    ['fails', 500],
  ])('should not delay responses when the endpoint %s', async (_name, endpointStatus) => {
    status = endpointStatus;
    app = await createApp({ DISMISSIBLE_WEBHOOK_URL: url, DISMISSIBLE_WEBHOOK_SECRET: SECRET });

    const start = Date.now();
    await runEveryOperation(app);

    // Less than the shortest retry delay
    expect(Date.now() - start).toBeLessThan(500);
  });

  it('should not send webhooks without a URL', async () => {
    app = await createApp({ DISMISSIBLE_WEBHOOK_URL: '', DISMISSIBLE_WEBHOOK_EVENTS: '' });

    expect(app.get(DISMISSIBLE_WEBHOOK_ADAPTER)).toBeInstanceOf(NullWebhookAdapter);
  });

  it.each([
    ['without a secret', { DISMISSIBLE_WEBHOOK_SECRET: '' }, /webhook\.secret/],
    ['without events', { DISMISSIBLE_WEBHOOK_EVENTS: '' }, /webhook\.events/],
    ['with an unknown event', { DISMISSIBLE_WEBHOOK_EVENTS: 'created' }, /webhook\.events/],
    ['with an invalid URL', { DISMISSIBLE_WEBHOOK_URL: 'example' }, /webhook\.url/],
  ])('should refuse to start %s', async (_name, env, message) => {
    await expect(
      createApp({ DISMISSIBLE_WEBHOOK_URL: url, DISMISSIBLE_WEBHOOK_SECRET: SECRET, ...env }),
    ).rejects.toThrow(message);
  });
});
