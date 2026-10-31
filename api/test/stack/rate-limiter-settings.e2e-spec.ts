import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createStackApp, uniqueId } from './stack';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('Rate limiter settings', () => {
  let app: INestApplication;

  const boot = async (env: NodeJS.ProcessEnv) => {
    app = await createStackApp('memory', 'none', {
      DISMISSIBLE_RATE_LIMITER_ENABLED: 'true',
      ...env,
    });
  };

  const get = (headers: Record<string, string>) =>
    request(app.getHttpServer())
      .get(`/v1/users/${uniqueId('user')}/items/${uniqueId('item')}`)
      .set(headers);

  afterEach(async () => {
    await app.close();
  });

  it('should share a limit only between requests matching every key type in and mode', async () => {
    await boot({
      DISMISSIBLE_RATE_LIMITER_POINTS: '2',
      DISMISSIBLE_RATE_LIMITER_DURATION: '60',
      DISMISSIBLE_RATE_LIMITER_KEY_TYPE: 'ip,origin',
      DISMISSIBLE_RATE_LIMITER_KEY_MODE: 'and',
    });
    const client = { 'x-forwarded-for': '203.0.113.30', origin: 'https://one.example.com' };

    await get(client).expect(200);
    await get(client).expect(200);
    await get(client).expect(429);

    await get({ ...client, origin: 'https://two.example.com' }).expect(200);
    await get({ ...client, 'x-forwarded-for': '203.0.113.31' }).expect(200);
  });

  it('should limit by the referrer alone when it is the only key type', async () => {
    await boot({
      DISMISSIBLE_RATE_LIMITER_POINTS: '1',
      DISMISSIBLE_RATE_LIMITER_DURATION: '60',
      DISMISSIBLE_RATE_LIMITER_KEY_TYPE: 'referrer',
    });
    const referer = 'https://one.example.com/page';

    await get({ referer, 'x-forwarded-for': '203.0.113.32' }).expect(200);
    await get({ referer, 'x-forwarded-for': '203.0.113.33' }).expect(429);
    await get({
      referer: 'https://two.example.com/page',
      'x-forwarded-for': '203.0.113.32',
    }).expect(200);
  });

  it('should allow requests again once the configured duration resets', async () => {
    await boot({
      DISMISSIBLE_RATE_LIMITER_POINTS: '1',
      DISMISSIBLE_RATE_LIMITER_DURATION: '2',
      DISMISSIBLE_RATE_LIMITER_BLOCK_DURATION: '0',
    });
    const client = { 'x-forwarded-for': '203.0.113.34' };

    await get(client).expect(200);
    await get(client).expect(429);
    await sleep(1200);
    await get(client).expect(429);
    await sleep(1100);
    await get(client).expect(200);
  });

  it('should keep blocking past the duration for the configured block duration', async () => {
    await boot({
      DISMISSIBLE_RATE_LIMITER_POINTS: '1',
      DISMISSIBLE_RATE_LIMITER_DURATION: '1',
      DISMISSIBLE_RATE_LIMITER_BLOCK_DURATION: '2',
    });
    const client = { 'x-forwarded-for': '203.0.113.35' };

    await get(client).expect(200);
    await get(client).expect(429);
    await sleep(1200);
    await get(client).expect(429);
    await sleep(1100);
    await get(client).expect(200);
  });
});
