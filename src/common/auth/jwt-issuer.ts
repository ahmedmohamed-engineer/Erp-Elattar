import { createHmac } from 'node:crypto';
import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export interface AccessTokenInput {
  userId: string;
  tokenVersion: number;
}

export interface IssuedAccessToken {
  accessToken: string;
  expiresIn: number;
}

function base64UrlJson(value: object): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

@Injectable()
export class JwtIssuer {
  constructor(private readonly configService: ConfigService) {}

  issue(input: AccessTokenInput): IssuedAccessToken {
    const secret = this.configService.get<string | null>('auth.jwtSecret') ?? null;
    const issuer = this.configService.get<string | null>('auth.jwtIssuer') ?? null;
    const audience = this.configService.get<string | null>('auth.jwtAudience') ?? null;
    const ttl = this.configService.get<number | null>('auth.jwtTtlSeconds') ?? null;
    if (
      secret === null ||
      secret.length === 0 ||
      issuer === null ||
      issuer.length === 0 ||
      audience === null ||
      audience.length === 0 ||
      ttl === null ||
      !Number.isInteger(ttl) ||
      ttl < 60
    ) {
      throw new ServiceUnavailableException('JWT authentication is not configured');
    }

    const nowSeconds = Math.floor(Date.now() / 1000);
    const header = base64UrlJson({ alg: 'HS256', typ: 'JWT' });
    const payload = base64UrlJson({
      sub: input.userId,
      ver: input.tokenVersion,
      iat: nowSeconds,
      exp: nowSeconds + ttl,
      iss: issuer,
      aud: audience,
    });
    const unsigned = `${header}.${payload}`;
    const signature = createHmac('sha256', secret).update(unsigned).digest('base64url');
    return { accessToken: `${unsigned}.${signature}`, expiresIn: ttl };
  }
}
