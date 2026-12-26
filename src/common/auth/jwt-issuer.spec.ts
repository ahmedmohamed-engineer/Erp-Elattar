import { ServiceUnavailableException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { verifyHs256Token } from './jwt-verifier';
import { JwtIssuer } from './jwt-issuer';

const SECRET = 'unit-test-jwt-secret';
const ISSUER = 'unit-issuer';
const AUDIENCE = 'unit-audience';
const TTL = 3600;
const NOW_MS = 1_800_000_000_000;
const NOW_SECONDS = 1_800_000_000;

function createIssuer(overrides: Record<string, unknown> = {}): JwtIssuer {
  const values: Record<string, unknown> = {
    'auth.jwtSecret': SECRET,
    'auth.jwtIssuer': ISSUER,
    'auth.jwtAudience': AUDIENCE,
    'auth.jwtTtlSeconds': TTL,
    ...overrides,
  };
  const configService = {
    get: jest.fn((key: string) => values[key]),
  } as unknown as ConfigService;
  return new JwtIssuer(configService);
}

describe('JwtIssuer', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('issues a signed HS256 token with the configured claims and lifetime', () => {
    jest.spyOn(Date, 'now').mockReturnValue(NOW_MS);
    const issuer = createIssuer();

    const result = issuer.issue({ userId: 'user-1', tokenVersion: 4 });

    expect(result.expiresIn).toBe(TTL);
    const parts = result.accessToken.split('.');
    expect(parts).toHaveLength(3);
    const header = JSON.parse(Buffer.from(parts[0] ?? '', 'base64url').toString('utf8')) as Record<
      string,
      unknown
    >;
    const payload = JSON.parse(Buffer.from(parts[1] ?? '', 'base64url').toString('utf8')) as Record<
      string,
      unknown
    >;
    expect(header).toEqual({ alg: 'HS256', typ: 'JWT' });
    expect(payload).toEqual({
      sub: 'user-1',
      ver: 4,
      iat: NOW_SECONDS,
      exp: NOW_SECONDS + TTL,
      iss: ISSUER,
      aud: AUDIENCE,
    });
    expect(
      verifyHs256Token(result.accessToken, SECRET, {
        nowSeconds: NOW_SECONDS,
        issuer: ISSUER,
        audience: AUDIENCE,
      }),
    ).toEqual({ actorId: 'user-1', tokenVersion: 4 });
  });

  it.each([
    ['missing secret', { 'auth.jwtSecret': null }],
    ['empty secret', { 'auth.jwtSecret': '' }],
    ['missing issuer', { 'auth.jwtIssuer': null }],
    ['empty issuer', { 'auth.jwtIssuer': '' }],
    ['missing audience', { 'auth.jwtAudience': null }],
    ['empty audience', { 'auth.jwtAudience': '' }],
    ['missing ttl', { 'auth.jwtTtlSeconds': null }],
    ['non-integer ttl', { 'auth.jwtTtlSeconds': 60.5 }],
    ['too-short ttl', { 'auth.jwtTtlSeconds': 59 }],
  ])('fails closed when JWT configuration is invalid: %s', (_label, overrides) => {
    const issuer = createIssuer(overrides);
    expect(() => issuer.issue({ userId: 'user-1', tokenVersion: 1 })).toThrow(
      ServiceUnavailableException,
    );
  });
});
