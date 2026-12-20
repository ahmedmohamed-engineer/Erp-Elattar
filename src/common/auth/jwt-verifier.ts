import { createHmac, timingSafeEqual } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export interface VerifiedActor {
  actorId: string;
  roles: readonly string[];
}

export interface JwtVerificationOptions {
  nowSeconds?: number;
  issuer?: string;
  audience?: string;
}

export const DEFAULT_JWT_ISSUER = 'atara-erp';
export const DEFAULT_JWT_AUDIENCE = 'atara-erp-api';

const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/;

function decodeSegment(segment: string): unknown {
  if (!BASE64URL_PATTERN.test(segment)) {
    return null;
  }
  try {
    return JSON.parse(Buffer.from(segment, 'base64url').toString('utf8')) as unknown;
  } catch {
    return null;
  }
}

function extractRoles(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.filter((role): role is string => typeof role === 'string');
  }
  if (typeof value === 'string') {
    return value.split(/[\s,]+/).filter((role) => role !== '');
  }
  return [];
}

function extractAudiences(value: unknown): string[] {
  if (typeof value === 'string') {
    return [value];
  }
  if (Array.isArray(value)) {
    return value.filter((audience): audience is string => typeof audience === 'string');
  }
  return [];
}

export function verifyHs256Token(
  token: string,
  secret: string,
  options: JwtVerificationOptions | number = {},
): VerifiedActor | null {
  const normalized = typeof options === 'number' ? { nowSeconds: options } : options;
  const nowSeconds = normalized.nowSeconds ?? Math.floor(Date.now() / 1000);
  const expectedIssuer = normalized.issuer ?? DEFAULT_JWT_ISSUER;
  const expectedAudience = normalized.audience ?? DEFAULT_JWT_AUDIENCE;
  const parts = token.split('.');
  if (parts.length !== 3) {
    return null;
  }
  const [headerSegment, payloadSegment, signatureSegment] = parts;
  if (
    headerSegment === undefined ||
    payloadSegment === undefined ||
    signatureSegment === undefined
  ) {
    return null;
  }

  const header = decodeSegment(headerSegment);
  if (
    typeof header !== 'object' ||
    header === null ||
    (header as { alg?: unknown }).alg !== 'HS256'
  ) {
    return null;
  }

  const expectedSignature = createHmac('sha256', secret)
    .update(`${headerSegment}.${payloadSegment}`)
    .digest();
  const providedSignature = Buffer.from(signatureSegment, 'base64url');
  if (
    providedSignature.length !== expectedSignature.length ||
    !timingSafeEqual(providedSignature, expectedSignature)
  ) {
    return null;
  }

  const payload = decodeSegment(payloadSegment);
  if (typeof payload !== 'object' || payload === null) {
    return null;
  }
  const claims = payload as {
    sub?: unknown;
    roles?: unknown;
    exp?: unknown;
    nbf?: unknown;
    iss?: unknown;
    aud?: unknown;
  };

  if (typeof claims.sub !== 'string' || claims.sub.trim() === '') {
    return null;
  }
  if (typeof claims.exp !== 'number' || !Number.isFinite(claims.exp) || nowSeconds >= claims.exp) {
    return null;
  }
  if (typeof claims.nbf === 'number' && nowSeconds < claims.nbf) {
    return null;
  }
  if (claims.iss !== expectedIssuer) {
    return null;
  }
  if (!extractAudiences(claims.aud).includes(expectedAudience)) {
    return null;
  }

  return { actorId: claims.sub, roles: extractRoles(claims.roles) };
}

@Injectable()
export class JwtVerifier {
  constructor(private readonly configService: ConfigService) {}

  verify(token: string): VerifiedActor | null {
    const secret = this.configService.get<string | null>('auth.jwtSecret') ?? null;
    const issuer = this.configService.get<string | null>('auth.jwtIssuer') ?? null;
    const audience = this.configService.get<string | null>('auth.jwtAudience') ?? null;
    if (
      secret === null ||
      secret.length === 0 ||
      issuer === null ||
      issuer.length === 0 ||
      audience === null ||
      audience.length === 0
    ) {
      return null;
    }
    return verifyHs256Token(token, secret, { issuer, audience });
  }
}
