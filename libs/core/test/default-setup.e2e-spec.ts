import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createTestApp, cleanupTestData } from './app-test.factory';

describe('DismissibleModule.forRoot() with no options (E2E)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    app = await createTestApp();
  });

  afterAll(async () => {
    if (app) {
      await cleanupTestData(app);
      await app.close();
    }
  });

  it('should start with in-memory storage and persist items', async () => {
    const url = '/v1/users/user-default/items/banner';

    const created = await request(app.getHttpServer()).get(url).expect(200);
    const fetched = await request(app.getHttpServer()).get(url).expect(200);

    expect(created.body.data.itemId).toBe('banner');
    expect(fetched.body.data.createdAt).toBe(created.body.data.createdAt);
  });
});
