import type { Server } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';

describe('Health (e2e)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleRef.createNestApplication();
    const config = app.get(ConfigService);
    app.setGlobalPrefix(config.getOrThrow<string>('apiPrefix'));
    await app.init();
  });

  afterAll(async () => {
    if (app !== undefined) await app.close();
  });

  it('GET /api/v1/health returns the standard API envelope', async () => {
    const server = app.getHttpServer() as Server;
    const response = await request(server).get('/api/v1/health').expect(200);
    const body: unknown = response.body;

    expect(body).toMatchObject({
      success: true,
      data: { status: 'ok', service: 'atara-erp' },
      error: null,
    });
  });
});
