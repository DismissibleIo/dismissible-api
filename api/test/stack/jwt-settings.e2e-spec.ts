import { createServer, Server } from 'http';
import { AddressInfo } from 'net';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import createJWKSMock, { JWKSMock } from 'mock-jwks';
import { setupServer, SetupServer } from 'msw/node';
import { http, HttpResponse } from 'msw';
import { createStackApp, uniqueId } from './stack';

const AUTH_DOMAIN = 'https://auth.settings.local';
const ISSUER = `${AUTH_DOMAIN}/`;
const AUDIENCE = 'dismissible-api';
const JWKS_URL = `${AUTH_DOMAIN}/.well-known/jwks.json`;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('JWT settings', () => {
  let app: INestApplication | undefined;
  let jwksMock: JWKSMock;
  let server: SetupServer;
  let jwksFetches = 0;

  const jwtEnv = {
    DISMISSIBLE_JWT_AUTH_ENABLED: 'true',
    DISMISSIBLE_JWT_AUTH_WELL_KNOWN_URL: `${AUTH_DOMAIN}/.well-known/openid-configuration`,
    DISMISSIBLE_JWT_AUTH_ISSUER: ISSUER,
    DISMISSIBLE_JWT_AUTH_AUDIENCE: AUDIENCE,
  };

  const boot = async (env: NodeJS.ProcessEnv) => {
    app = await createStackApp('memory', 'none', { ...jwtEnv, ...env });
  };

  const tokenWith = (claims: Record<string, unknown>) =>
    jwksMock.token({ aud: AUDIENCE, iss: ISSUER, ...claims });

  const getAs = (userId: string, token: string) =>
    request(app?.getHttpServer())
      .get(`/v1/users/${userId}/items/${uniqueId('item')}`)
      .set('authorization', `Bearer ${token}`);

  beforeAll(() => {
    jwksMock = createJWKSMock(AUTH_DOMAIN);
    server = setupServer(
      http.get(jwtEnv.DISMISSIBLE_JWT_AUTH_WELL_KNOWN_URL, () =>
        HttpResponse.json({ issuer: ISSUER, jwks_uri: JWKS_URL }),
      ),
      jwksMock.mswHandler,
    );
    server.events.on('request:start', ({ request: { url } }) => {
      if (url === JWKS_URL) {
        jwksFetches++;
      }
    });
    server.listen({ onUnhandledRequest: 'bypass' });
  });

  afterAll(() => {
    server.close();
  });

  beforeEach(() => {
    jwksFetches = 0;
  });

  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  describe('algorithms', () => {
    it('should reject a token signed with an algorithm that is not allowed', async () => {
      await boot({ DISMISSIBLE_JWT_AUTH_ALGORITHMS: 'RS512' });
      const userId = uniqueId('user');

      const response = await getAs(userId, tokenWith({ sub: userId })).expect(401);

      expect(response.body.error.message).toContain('invalid algorithm');
    });

    it('should accept any algorithm in a comma separated list', async () => {
      await boot({ DISMISSIBLE_JWT_AUTH_ALGORITHMS: 'RS512,RS256' });
      const userId = uniqueId('user');

      await getAs(userId, tokenWith({ sub: userId })).expect(200);
    });
  });

  describe('JWKS cache', () => {
    const requestTwice = async (pauseMs: number) => {
      const userId = uniqueId('user');
      const token = tokenWith({ sub: userId });
      await getAs(userId, token).expect(200);
      await sleep(pauseMs);
      await getAs(userId, token).expect(200);
    };

    it('should reuse the keys within the configured duration', async () => {
      await boot({ DISMISSIBLE_JWT_AUTH_JWKS_CACHE_DURATION: '60000' });

      await requestTwice(100);

      expect(jwksFetches).toBe(1);
    });

    it('should fetch the keys again once the configured duration expires', async () => {
      await boot({ DISMISSIBLE_JWT_AUTH_JWKS_CACHE_DURATION: '50' });

      await requestTwice(100);

      expect(jwksFetches).toBe(2);
    });
  });

  describe('request timeout', () => {
    // Answers discovery requests and never answers anything else
    let authServer: Server;
    let authUrl: string;

    beforeAll(async () => {
      authServer = createServer((req, res) => {
        if (req.url === '/discovery') {
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify({ jwks_uri: `${authUrl}/silent` }));
        }
      });
      await new Promise<void>((resolve) => authServer.listen(0, '127.0.0.1', resolve));
      authUrl = `http://127.0.0.1:${(authServer.address() as AddressInfo).port}`;
    });

    afterAll(async () => {
      authServer.closeAllConnections();
      await new Promise((resolve) => authServer.close(resolve));
    });

    it('should give up on a silent discovery endpoint', async () => {
      await expect(
        boot({
          DISMISSIBLE_JWT_AUTH_WELL_KNOWN_URL: `${authUrl}/silent`,
          DISMISSIBLE_JWT_AUTH_REQUEST_TIMEOUT: '100',
        }),
      ).rejects.toThrow(/timeout of 100ms/);
    });

    it('should give up on a silent JWKS endpoint', async () => {
      await boot({
        DISMISSIBLE_JWT_AUTH_WELL_KNOWN_URL: `${authUrl}/discovery`,
        DISMISSIBLE_JWT_AUTH_REQUEST_TIMEOUT: '100',
      });
      const userId = uniqueId('user');

      const response = await getAs(userId, tokenWith({ sub: userId })).expect(401);

      expect(response.body.error.message).toContain('Unable to find signing key');
    });
  });

  describe('priority', () => {
    const limitOneRequest = {
      DISMISSIBLE_RATE_LIMITER_ENABLED: 'true',
      DISMISSIBLE_RATE_LIMITER_POINTS: '1',
      DISMISSIBLE_RATE_LIMITER_DURATION: '60',
    };

    const unauthenticatedStatuses = async () => {
      const statuses: number[] = [];
      for (let i = 0; i < 2; i++) {
        const { status } = await request(app?.getHttpServer())
          .get(`/v1/users/${uniqueId('user')}/items/${uniqueId('item')}`)
          .set('x-forwarded-for', '203.0.113.20');
        statuses.push(status);
      }
      return statuses;
    };

    it('should limit unauthenticated requests when the rate limiter runs first', async () => {
      await boot(limitOneRequest);

      expect(await unauthenticatedStatuses()).toEqual([401, 429]);
    });

    it('should authenticate first when the JWT hook has the lower priority', async () => {
      await boot({ ...limitOneRequest, DISMISSIBLE_JWT_AUTH_PRIORITY: '-200' });

      expect(await unauthenticatedStatuses()).toEqual([401, 401]);
    });

    it('should authenticate first when the rate limiter has the higher priority', async () => {
      await boot({ ...limitOneRequest, DISMISSIBLE_RATE_LIMITER_PRIORITY: '0' });

      expect(await unauthenticatedStatuses()).toEqual([401, 401]);
    });
  });

  describe('user id matching', () => {
    it('should accept a token for another user when matching is disabled', async () => {
      await boot({ DISMISSIBLE_JWT_AUTH_MATCH_USER_ID: 'false' });

      await getAs(uniqueId('user'), tokenWith({ sub: uniqueId('user') })).expect(200);
    });

    it('should match against the configured claim instead of sub', async () => {
      await boot({ DISMISSIBLE_JWT_AUTH_USER_ID_CLAIM: 'account' });
      const userId = uniqueId('user');

      await getAs(userId, tokenWith({ sub: uniqueId('user'), account: userId })).expect(200);
      await getAs(userId, tokenWith({ sub: userId, account: uniqueId('user') })).expect(403);
    });

    it.each([undefined, '', 42])('should reject a missing or invalid claim (%s)', async (claim) => {
      await boot({ DISMISSIBLE_JWT_AUTH_USER_ID_CLAIM: 'account' });
      const userId = uniqueId('user');

      await getAs(userId, tokenWith({ sub: userId, account: claim })).expect(403);
    });

    it('should accept a user id contained in the claim with substring matching', async () => {
      await boot({ DISMISSIBLE_JWT_AUTH_USER_ID_MATCH_TYPE: 'substring' });
      const userId = uniqueId('user');

      await getAs(userId, tokenWith({ sub: `auth0|${userId}` })).expect(200);
      await getAs(userId, tokenWith({ sub: `auth0|${uniqueId('user')}` })).expect(403);
    });

    it('should compare the first capture group with regex matching', async () => {
      await boot({
        DISMISSIBLE_JWT_AUTH_USER_ID_MATCH_TYPE: 'regex',
        DISMISSIBLE_JWT_AUTH_USER_ID_MATCH_REGEX: '^(.+)@clients$',
      });
      const userId = uniqueId('user');

      await getAs(userId, tokenWith({ sub: `${userId}@clients` })).expect(200);
      await getAs(userId, tokenWith({ sub: `${uniqueId('user')}@clients` })).expect(403);
      await getAs(userId, tokenWith({ sub: userId })).expect(403);
    });

    it('should compare the full match of a regex without a capture group', async () => {
      await boot({
        DISMISSIBLE_JWT_AUTH_USER_ID_MATCH_TYPE: 'regex',
        DISMISSIBLE_JWT_AUTH_USER_ID_MATCH_REGEX: '^user-[0-9a-f-]+',
      });
      const userId = uniqueId('user');

      await getAs(userId, tokenWith({ sub: `${userId}@clients` })).expect(200);
      await getAs(uniqueId('user'), tokenWith({ sub: `${userId}@clients` })).expect(403);
    });
  });
});
