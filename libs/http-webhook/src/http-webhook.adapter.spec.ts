import { createHmac } from 'crypto';
import { createServer, IncomingHttpHeaders, RequestListener, Server } from 'http';
import { AddressInfo } from 'net';
import { setTimeout as sleep } from 'timers/promises';
import { mock, Mock } from 'ts-jest-mocker';
import { IDismissibleLogger } from '@dismissible/nestjs-logger';
import { IWebhookPayload, WebhookEventType } from '@dismissible/nestjs-webhook';
import { HttpWebhookAdapter } from './http-webhook.adapter';
import { HttpWebhookConfig, HttpWebhookEvent } from './http-webhook.config';

// Skips the retry delays and controls the shutdown timeout
jest.mock('timers/promises', () => ({ setTimeout: jest.fn() }));
const mockSleep = jest.mocked(sleep);

const SECRET = 'test-secret';
const SHUTDOWN_TIMEOUT_MS = 5000;

const createPayload = (
  type: WebhookEventType = 'dismissible.item.created',
  id = 'event-1',
): IWebhookPayload => ({
  id,
  type,
  occurredAt: '2024-01-15T10:00:00.000Z',
  data: {
    itemId: 'item-1',
    userId: 'user-1',
    item: { id: 'item-1', userId: 'user-1', createdAt: new Date('2024-01-15T10:00:00.000Z') },
  },
});

describe('HttpWebhookAdapter', () => {
  let logger: Mock<IDismissibleLogger>;
  let server: Server;
  let url: string;
  let requests: { headers: IncomingHttpHeaders; body: string }[];
  let respond: RequestListener;

  const createAdapter = (config: Partial<HttpWebhookConfig> = {}) =>
    new HttpWebhookAdapter({ url, secret: SECRET, ...config }, logger);

  /** Lets shutdown wait for every delivery, however long it takes */
  const flush = (adapter: HttpWebhookAdapter) => adapter.onApplicationShutdown();

  const respondWith = (...statuses: number[]) => {
    respond = (_req, res) => {
      res.statusCode = (statuses.length > 1 ? statuses.shift() : statuses[0]) ?? 200;
      res.end();
    };
  };

  beforeEach(async () => {
    logger = mock<IDismissibleLogger>({ failIfMockNotProvided: false });
    logger.debug = jest.fn();
    logger.error = jest.fn();
    mockSleep.mockImplementation((ms) =>
      ms === SHUTDOWN_TIMEOUT_MS ? new Promise(() => undefined) : Promise.resolve(undefined),
    );

    requests = [];
    respondWith(200);
    server = createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => (body += chunk));
      req.on('end', () => {
        requests.push({ headers: req.headers, body });
        respond(req, res);
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/hook`;
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    mockSleep.mockReset();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  it.each([undefined, ''])('should refuse to start with secret %p', (secret) => {
    expect(() => createAdapter({ secret })).toThrow(/secret is required/);
  });

  describe('request', () => {
    it('should send the payload with a signature the receiver can verify', async () => {
      const adapter = createAdapter();

      await adapter.emit(createPayload());
      await flush(adapter);

      expect(requests).toHaveLength(1);
      const [{ headers, body }] = requests;
      expect(JSON.parse(body)).toEqual(JSON.parse(JSON.stringify(createPayload())));
      expect(headers['content-type']).toBe('application/json');

      const timestamp = headers['x-dismissible-timestamp'];
      expect(Math.abs(Number(timestamp) - Date.now() / 1000)).toBeLessThan(5);
      const expected = createHmac('sha256', SECRET).update(`${timestamp}.${body}`).digest('hex');
      expect(headers['x-dismissible-signature']).toBe(`sha256=${expected}`);
    });

    it('should send the item as it was when the event was emitted', async () => {
      const adapter = createAdapter();
      const payload = createPayload();

      await adapter.emit(payload);
      payload.data.item.dismissedAt = new Date();
      await flush(adapter);

      expect(JSON.parse(requests[0].body).data.item.dismissedAt).toBeUndefined();
    });
  });

  describe('event selection', () => {
    const types: WebhookEventType[] = [
      'dismissible.item.created',
      'dismissible.item.retrieved',
      'dismissible.item.dismissed',
      'dismissible.item.restored',
    ];
    const emitAll = async (adapter: HttpWebhookAdapter) => {
      for (const type of types) {
        await adapter.emit(createPayload(type));
      }
      await flush(adapter);
      return requests.map(({ body }) => JSON.parse(body).type).sort();
    };

    it('should send everything except retrieved by default', async () => {
      expect(await emitAll(createAdapter())).toEqual([
        'dismissible.item.created',
        'dismissible.item.dismissed',
        'dismissible.item.restored',
      ]);
    });

    it.each([
      [HttpWebhookEvent.CREATE, 'dismissible.item.created'],
      [HttpWebhookEvent.RETRIEVED, 'dismissible.item.retrieved'],
      [HttpWebhookEvent.DISMISS, 'dismissible.item.dismissed'],
      [HttpWebhookEvent.RESTORE, 'dismissible.item.restored'],
    ])('should only send %s events when configured', async (event, type) => {
      expect(await emitAll(createAdapter({ events: [event] }))).toEqual([type]);
    });
  });

  describe('retries', () => {
    it.each([429, 500, 503])('should retry status %i with the same event', async (status) => {
      respondWith(status, 200);
      const adapter = createAdapter();

      await adapter.emit(createPayload());
      await flush(adapter);

      expect(requests).toHaveLength(2);
      expect(requests[1].body).toBe(requests[0].body);
      expect(logger.error).not.toHaveBeenCalled();
    });

    it('should wait longer before each retry, and give up after three attempts', async () => {
      respondWith(500);
      const adapter = createAdapter();

      await adapter.emit(createPayload());
      await flush(adapter);

      expect(requests).toHaveLength(3);
      const delays = mockSleep.mock.calls
        .map(([ms]) => ms as number)
        .filter((ms) => ms !== SHUTDOWN_TIMEOUT_MS);
      expect(delays).toHaveLength(2);
      expect(delays[0]).toBeGreaterThanOrEqual(500);
      expect(delays[0]).toBeLessThanOrEqual(1000);
      expect(delays[1]).toBeGreaterThanOrEqual(1000);
      expect(delays[1]).toBeLessThanOrEqual(2000);
      expect(logger.error).toHaveBeenCalledWith('Webhook delivery failed', {
        id: 'event-1',
        type: 'dismissible.item.created',
        attempts: 3,
        reason: 'Endpoint responded with status 500',
      });
    });

    it.each([302, 400, 401, 404])('should not retry status %i', async (status) => {
      respondWith(status);
      const adapter = createAdapter();

      await adapter.emit(createPayload());
      await flush(adapter);

      expect(requests).toHaveLength(1);
      expect(logger.error).toHaveBeenCalledWith(
        'Webhook delivery failed',
        expect.objectContaining({ attempts: 1 }),
      );
    });

    it('should not follow redirects', async () => {
      respond = (_req, res) => res.writeHead(307, { location: url }).end();
      const adapter = createAdapter();

      await adapter.emit(createPayload());
      await flush(adapter);

      expect(requests).toHaveLength(1);
    });

    it('should retry when the connection fails', async () => {
      respond = (req) => req.socket.destroy();
      const adapter = createAdapter();

      await adapter.emit(createPayload());
      await flush(adapter);

      expect(logger.error).toHaveBeenCalledWith(
        'Webhook delivery failed',
        expect.objectContaining({ attempts: 3, reason: expect.stringMatching(/UND_ERR|ECONN/) }),
      );
    });

    it('should retry when the endpoint does not answer in time', async () => {
      respond = () => undefined;
      const timeout = AbortSignal.timeout.bind(AbortSignal);
      const timeoutSpy = jest.spyOn(AbortSignal, 'timeout').mockImplementation(() => timeout(20));
      const adapter = createAdapter();

      await adapter.emit(createPayload());
      await flush(adapter);

      expect(timeoutSpy).toHaveBeenCalledWith(5000);
      expect(logger.error).toHaveBeenCalledWith(
        'Webhook delivery failed',
        expect.objectContaining({ attempts: 3, reason: expect.stringContaining('timeout') }),
      );
    });
  });

  describe('queue', () => {
    let release: () => void;

    /** Holds every request open until released, and returns once ten have arrived */
    const block = () => {
      const released = new Promise<void>((resolve) => (release = resolve));
      return new Promise<void>((resolve) => {
        respond = async (_req, res) => {
          if (requests.length === 10) {
            resolve();
          }
          await released;
          res.end();
        };
      });
    };

    it('should send at most ten at a time and deliver the rest afterwards', async () => {
      const full = block();
      const adapter = createAdapter();

      for (let i = 0; i < 25; i++) {
        await adapter.emit(createPayload(undefined, `event-${i}`));
      }
      await full;
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(requests).toHaveLength(10);

      release();
      await flush(adapter);

      expect(new Set(requests.map(({ body }) => JSON.parse(body).id)).size).toBe(25);
    });

    it('should drop events once the queue is full', async () => {
      block();
      const adapter = createAdapter();

      for (let i = 0; i < 1011; i++) {
        await adapter.emit(createPayload(undefined, `event-${i}`));
      }

      expect(logger.error).toHaveBeenCalledTimes(1);
      expect(logger.error).toHaveBeenCalledWith('Webhook dropped', {
        id: 'event-1010',
        type: 'dismissible.item.created',
        reason: 'queue is full',
      });

      release();
      await flush(adapter);
      expect(requests).toHaveLength(1010);
    });
  });

  describe('shutdown', () => {
    it('should give up on pending webhooks after the timeout', async () => {
      respond = () => undefined;
      mockSleep.mockResolvedValue(undefined);
      const adapter = createAdapter();

      for (let i = 0; i < 12; i++) {
        await adapter.emit(createPayload(undefined, `event-${i}`));
      }
      await adapter.onApplicationShutdown();

      expect(logger.error).toHaveBeenCalledWith('Shut down with undelivered webhooks', {
        undelivered: 12,
      });
    });

    it('should not accept events after shutdown', async () => {
      const adapter = createAdapter();
      await adapter.onApplicationShutdown();

      await adapter.emit(createPayload());

      expect(requests).toHaveLength(0);
      expect(logger.error).toHaveBeenCalledWith(
        'Webhook dropped',
        expect.objectContaining({ reason: 'shutting down' }),
      );
    });
  });
});
