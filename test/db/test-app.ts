import { createHmac } from 'node:crypto';
import type { INestApplication, Type } from '@nestjs/common';
import { ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { AppModule } from '../../src/app.module';
import { DEFAULT_JWT_AUDIENCE, DEFAULT_JWT_ISSUER } from '../../src/common/auth/jwt-verifier';
import { DomainExceptionFilter } from '../../src/common/http/domain-exception.filter';

export async function createIntegrationApp(controllers: Type[] = []): Promise<INestApplication> {
  const moduleRef = await Test.createTestingModule({
    imports: [AppModule],
    controllers,
  }).compile();

  const app = moduleRef.createNestApplication();
  const config = app.get(ConfigService);
  app.setGlobalPrefix(config.getOrThrow<string>('apiPrefix'));
  app.useGlobalFilters(new DomainExceptionFilter());
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
  await app.init();
  return app;
}

function base64UrlJson(value: object): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

export function signTestJwt(
  payload: {
    sub: string;
    roles?: string[] | string;
    exp?: number;
    nbf?: number;
    iss?: string | null;
    aud?: string | string[] | null;
  },
  secret = process.env.JWT_SECRET ?? 'integration-test-jwt-secret',
): string {
  const nowSeconds = Math.floor(Date.now() / 1000);
  const header = base64UrlJson({ alg: 'HS256', typ: 'JWT' });
  const body = base64UrlJson({
    iss: process.env.JWT_ISSUER ?? DEFAULT_JWT_ISSUER,
    aud: process.env.JWT_AUDIENCE ?? DEFAULT_JWT_AUDIENCE,
    exp: nowSeconds + 3600,
    ...payload,
  });
  const unsigned = `${header}.${body}`;
  const signature = createHmac('sha256', secret).update(unsigned).digest('base64url');
  return `${unsigned}.${signature}`;
}
