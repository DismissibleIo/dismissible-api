import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { HttpWebhookConfig } from './http-webhook.config';

const VALID = { url: 'https://example.com/hook', secret: 'secret' };

const getInvalidProperties = async (config: object) =>
  (await validate(plainToInstance(HttpWebhookConfig, config))).map(({ property }) => property);

describe('HttpWebhookConfig', () => {
  it('should accept a URL and secret alone', async () => {
    expect(await getInvalidProperties(VALID)).toEqual([]);
  });

  it.each(['http://localhost:3000/hook', 'http://receiver:8080', 'http://10.0.0.1/hook'])(
    'should accept the internal URL %s',
    async (url) => {
      expect(await getInvalidProperties({ ...VALID, url })).toEqual([]);
    },
  );

  it.each([
    undefined,
    '',
    'example.com/hook',
    'ftp://example.com',
    'https://user:pass@example.com',
  ])('should reject the URL %p', async (url) => {
    expect(await getInvalidProperties({ ...VALID, url })).toEqual(['url']);
  });

  it.each([undefined, ''])('should reject the secret %p', async (secret) => {
    expect(await getInvalidProperties({ ...VALID, secret })).toEqual(['secret']);
  });

  it('should split comma-separated events', async () => {
    const config = plainToInstance(HttpWebhookConfig, { ...VALID, events: 'create, retrieved' });

    expect(config.events).toEqual(['create', 'retrieved']);
    expect(await validate(config)).toEqual([]);
  });

  it.each(['', 'unknown', 'create,unknown'])('should reject the events %p', async (events) => {
    expect(await getInvalidProperties({ ...VALID, events })).toEqual(['events']);
  });
});
