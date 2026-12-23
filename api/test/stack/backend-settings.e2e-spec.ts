import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { DISMISSIBLE_STORAGE_ADAPTER, IDismissibleStorage } from '@dismissible/nestjs-storage';
import { DISMISSIBLE_CACHE_ADAPTER, IDismissibleCache } from '@dismissible/nestjs-cache';
import { RedisClientService } from '@dismissible/nestjs-redis-cache';
import {
  CreateTableCommand,
  DeleteTableCommand,
  DynamoDBClient,
  GetItemCommand,
} from '@aws-sdk/client-dynamodb';
import { FakeDynamoDB, signatureFor } from './fake-dynamodb';
import { FakeRedis } from './fake-redis';
import { createStackApp, uniqueId } from './stack';

/**
 * The Docker image declares every optional setting as an empty environment variable.
 */
const DOCKER_IMAGE_EMPTY_ENV: NodeJS.ProcessEnv = {
  DISMISSIBLE_CACHE_MEMORY_MAX_ITEMS: '',
  DISMISSIBLE_CACHE_MEMORY_TTL_MS: '',
  DISMISSIBLE_CACHE_REDIS_KEY_PREFIX: '',
  DISMISSIBLE_CACHE_REDIS_TTL_MS: '',
  DISMISSIBLE_CACHE_REDIS_ENABLE_READY_CHECK: '',
  DISMISSIBLE_CACHE_REDIS_MAX_RETRIES: '',
  DISMISSIBLE_CACHE_REDIS_CONNECTION_TIMEOUT_MS: '',
  DISMISSIBLE_STORAGE_DYNAMODB_AWS_SESSION_TOKEN: '',
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('Backend settings', () => {
  let app: INestApplication | undefined;
  const userId = uniqueId('user');

  const getItem = (itemId: string) =>
    request(app?.getHttpServer()).get(`/v1/users/${userId}/items/${itemId}`).expect(200);

  const closeApp = async () => {
    await app?.close();
    app = undefined;
  };

  afterEach(closeApp);

  describe('empty optional environment variables', () => {
    it.each([
      ['redis', 'memory'],
      ['memory', 'memory'],
      ['redis', 'postgres'],
      ['redis', 'dynamodb'],
    ] as const)('should boot the %s cache with %s storage', async (cache, storage) => {
      app = await createStackApp(storage, cache, DOCKER_IMAGE_EMPTY_ENV);

      const itemId = uniqueId('item');
      await getItem(itemId);

      const cached = await app
        .get<IDismissibleCache>(DISMISSIBLE_CACHE_ADAPTER)
        .get(userId, itemId);
      expect(cached?.userId).toBe(userId);
    });

    it('should apply the redis defaults', async () => {
      app = await createStackApp('memory', 'redis', DOCKER_IMAGE_EMPTY_ENV);

      const itemId = uniqueId('item');
      await getItem(itemId);

      const ttl = await app
        .get(RedisClientService)
        .getClient()
        .ttl(`dismissible:cache:${userId}:${itemId}`);
      expect(ttl).toBeGreaterThan(5 * 60 * 60);
    });
  });

  describe('redis cache', () => {
    it('should write under the default key prefix when no prefix is set', async () => {
      app = await createStackApp('memory', 'redis');

      const itemId = uniqueId('item');
      await getItem(itemId);

      const client = app.get(RedisClientService).getClient();
      expect(await client.exists(`dismissible:cache:${userId}:${itemId}`)).toBe(1);
    });

    it('should apply the key prefix and ttl', async () => {
      app = await createStackApp('memory', 'redis', {
        DISMISSIBLE_CACHE_REDIS_KEY_PREFIX: 'e2e:prefix:',
        DISMISSIBLE_CACHE_REDIS_TTL_MS: '30000',
      });

      const itemId = uniqueId('item');
      await getItem(itemId);

      const client = app.get(RedisClientService).getClient();
      const ttl = await client.ttl(`e2e:prefix:${userId}:${itemId}`);
      expect(ttl).toBeGreaterThan(0);
      expect(ttl).toBeLessThanOrEqual(30);
    });

    it('should fail to boot when redis cannot be reached', async () => {
      await expect(
        createStackApp('memory', 'redis', {
          DISMISSIBLE_CACHE_REDIS_URL: 'redis://localhost:1',
          DISMISSIBLE_CACHE_REDIS_CONNECTION_TIMEOUT_MS: '200',
        }),
      ).rejects.toThrow(/Redis connection failed/);
    });

    describe('against a server under test control', () => {
      let fakeRedis: FakeRedis;

      const startFake = async (behaviour?: ConstructorParameters<typeof FakeRedis>[0]) => {
        fakeRedis = new FakeRedis(behaviour);
        return { DISMISSIBLE_CACHE_REDIS_URL: await fakeRedis.start() };
      };

      afterEach(async () => {
        await closeApp();
        await fakeRedis.stop();
      });

      it('should give up on a silent server after the connection timeout', async () => {
        const env = await startFake({ silent: true });

        await expect(
          createStackApp('memory', 'redis', {
            ...env,
            DISMISSIBLE_CACHE_REDIS_CONNECTION_TIMEOUT_MS: '200',
          }),
        ).rejects.toThrow(/timeout after 200ms/);
      });

      it('should wait for a server that is still loading when the ready check is on', async () => {
        const env = await startFake({ loading: true });

        await expect(
          createStackApp('memory', 'redis', {
            ...env,
            DISMISSIBLE_CACHE_REDIS_ENABLE_READY_CHECK: 'true',
            DISMISSIBLE_CACHE_REDIS_CONNECTION_TIMEOUT_MS: '200',
          }),
        ).rejects.toThrow(/timeout after 200ms/);
        expect(fakeRedis.commands).toContain('INFO');
      });

      it('should not ask a server if it is ready when the ready check is off', async () => {
        const env = await startFake({ loading: true });

        app = await createStackApp('memory', 'redis', {
          ...env,
          DISMISSIBLE_CACHE_REDIS_ENABLE_READY_CHECK: 'false',
          DISMISSIBLE_CACHE_REDIS_CONNECTION_TIMEOUT_MS: '200',
        });

        expect(fakeRedis.commands).toContain('PING');
        expect(fakeRedis.commands).not.toContain('INFO');
      });

      it.each([1, 2])('should fail a command after %i retries', async (retries) => {
        const env = await startFake();
        app = await createStackApp('memory', 'redis', {
          ...env,
          DISMISSIBLE_CACHE_REDIS_MAX_RETRIES: String(retries),
        });
        const client = app.get(RedisClientService).getClient();

        await fakeRedis.stop();
        await expect(client.get('key')).rejects.toThrow(`(which is ${retries})`);

        // Lets the app close cleanly
        await fakeRedis.start();
        await new Promise((resolve) => client.once('ready', resolve));
      });
    });
  });

  describe('dynamodb storage', () => {
    const credentialEnv = {
      DISMISSIBLE_STORAGE_DYNAMODB_AWS_REGION: 'eu-west-2',
      DISMISSIBLE_STORAGE_DYNAMODB_AWS_ACCESS_KEY_ID: 'AKIAE2EEXAMPLE',
      DISMISSIBLE_STORAGE_DYNAMODB_AWS_SECRET_ACCESS_KEY: 'e2e-secret-key',
    };

    describe('requests sent by the SDK', () => {
      let fakeDynamoDB: FakeDynamoDB;

      const bootAgainstFake = async (env: NodeJS.ProcessEnv) => {
        fakeDynamoDB = new FakeDynamoDB();
        app = await createStackApp('dynamodb', 'none', {
          ...credentialEnv,
          DISMISSIBLE_STORAGE_DYNAMODB_ENDPOINT: await fakeDynamoDB.start(),
          ...env,
        });
        await getItem(uniqueId('item'));
        expect(fakeDynamoDB.requests.length).toBeGreaterThan(0);
        return fakeDynamoDB.requests;
      };

      afterEach(async () => {
        await closeApp();
        await fakeDynamoDB.stop();
      });

      it('should use the configured table', async () => {
        const requests = await bootAgainstFake({
          DISMISSIBLE_STORAGE_DYNAMODB_TABLE_NAME: 'e2e-custom-table',
        });

        for (const { body } of requests) {
          expect(JSON.parse(body).TableName).toBe('e2e-custom-table');
        }
      });

      it('should sign for the configured region with the configured credentials', async () => {
        const requests = await bootAgainstFake({});

        for (const req of requests) {
          expect(req.headers.authorization).toMatch(
            /Credential=AKIAE2EEXAMPLE\/\d{8}\/eu-west-2\/dynamodb\/aws4_request/,
          );
          expect(req.headers.authorization).toContain(
            `Signature=${signatureFor(req, 'e2e-secret-key')}`,
          );
          expect(req.headers['x-amz-security-token']).toBeUndefined();
        }
      });

      it('should send and sign the session token', async () => {
        const requests = await bootAgainstFake({
          DISMISSIBLE_STORAGE_DYNAMODB_AWS_SESSION_TOKEN: 'e2e-session-token',
        });

        for (const req of requests) {
          expect(req.headers['x-amz-security-token']).toBe('e2e-session-token');
          expect(req.headers.authorization).toContain('x-amz-security-token');
          expect(req.headers.authorization).toContain(
            `Signature=${signatureFor(req, 'e2e-secret-key')}`,
          );
        }
      });
    });

    it('should store items in the configured table', async () => {
      const tableName = uniqueId('e2e-table');
      const client = new DynamoDBClient({
        region: credentialEnv.DISMISSIBLE_STORAGE_DYNAMODB_AWS_REGION,
        endpoint: 'http://localhost:4566',
        credentials: {
          accessKeyId: credentialEnv.DISMISSIBLE_STORAGE_DYNAMODB_AWS_ACCESS_KEY_ID,
          secretAccessKey: credentialEnv.DISMISSIBLE_STORAGE_DYNAMODB_AWS_SECRET_ACCESS_KEY,
        },
      });
      await client.send(
        new CreateTableCommand({
          TableName: tableName,
          BillingMode: 'PAY_PER_REQUEST',
          KeySchema: [
            { AttributeName: 'userId', KeyType: 'HASH' },
            { AttributeName: 'id', KeyType: 'RANGE' },
          ],
          AttributeDefinitions: [
            { AttributeName: 'userId', AttributeType: 'S' },
            { AttributeName: 'id', AttributeType: 'S' },
          ],
        }),
      );

      try {
        app = await createStackApp('dynamodb', 'none', {
          ...credentialEnv,
          DISMISSIBLE_STORAGE_DYNAMODB_TABLE_NAME: tableName,
        });

        const itemId = uniqueId('item');
        await getItem(itemId);

        const { Item } = await client.send(
          new GetItemCommand({
            TableName: tableName,
            Key: { userId: { S: userId }, id: { S: itemId } },
          }),
        );
        expect(Item?.id).toEqual({ S: itemId });
      } finally {
        await client.send(new DeleteTableCommand({ TableName: tableName }));
        client.destroy();
      }
    });
  });

  describe('memory cache', () => {
    it('should evict the oldest item beyond maxItems', async () => {
      app = await createStackApp('memory', 'memory', { DISMISSIBLE_CACHE_MEMORY_MAX_ITEMS: '1' });
      const cache = app.get<IDismissibleCache>(DISMISSIBLE_CACHE_ADAPTER);

      const [oldest, newest] = [uniqueId('item'), uniqueId('item')];
      await getItem(oldest);
      await getItem(newest);

      expect(await cache.get(userId, oldest)).toBeNull();
      expect(await cache.get(userId, newest)).not.toBeNull();
    });

    it('should expire items after ttlMs', async () => {
      app = await createStackApp('memory', 'memory', { DISMISSIBLE_CACHE_MEMORY_TTL_MS: '50' });
      const cache = app.get<IDismissibleCache>(DISMISSIBLE_CACHE_ADAPTER);

      const itemId = uniqueId('item');
      await getItem(itemId);
      await sleep(100);

      expect(await cache.get(userId, itemId)).toBeNull();
    });
  });

  describe('memory storage', () => {
    it('should evict the oldest item beyond maxItems', async () => {
      app = await createStackApp('memory', 'none', { DISMISSIBLE_STORAGE_MEMORY_MAX_ITEMS: '1' });
      const storage = app.get<IDismissibleStorage>(DISMISSIBLE_STORAGE_ADAPTER);

      const [oldest, newest] = [uniqueId('item'), uniqueId('item')];
      await getItem(oldest);
      await getItem(newest);

      expect(await storage.get(userId, oldest)).toBeNull();
      expect(await storage.get(userId, newest)).not.toBeNull();
    });

    it('should expire items after ttlMs', async () => {
      app = await createStackApp('memory', 'none', { DISMISSIBLE_STORAGE_MEMORY_TTL_MS: '50' });
      const storage = app.get<IDismissibleStorage>(DISMISSIBLE_STORAGE_ADAPTER);

      const itemId = uniqueId('item');
      await getItem(itemId);
      await sleep(100);

      expect(await storage.get(userId, itemId)).toBeNull();
    });
  });
});
