import { createHmac } from 'node:crypto';
import type { ConfigService } from '@nestjs/config';
import {
  DEFAULT_JWT_AUDIENCE,
  DEFAULT_JWT_ISSUER,
  JwtVerifier,
  verifyHs256Token,
} from './jwt-verifier';

const secret = 'test-secret';
const issuer = 'test-issuer';
const audience = 'test-audience';

function base64url(value: object): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

function signToken(
  payload: Record<string, unknown>,
  signingSecret = secret,
  header: Record<string, unknown> = { alg: 'HS256', typ: 'JWT' },
): string {
  const unsigned = `${base64url(header)}.${base64url(payload)}`;
  const signature = createHmac('sha256', signingSecret).update(unsigned).digest('base64url');
  return `${unsigned}.${signature}`;
}

function validClaims(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    sub: 'user-1',
    roles: ['admin', 'cashier'],
    exp: 2_000_000_000,
    iss: issuer,
    aud: audience,
    ...overrides,
  };
}

function verify(token: string): ReturnType<typeof verifyHs256Token> {
  return verifyHs256Token(token, secret, {
    nowSeconds: 1_000_000_000,
    issuer,
    audience,
  });
}

describe('JwtVerifier', () => {
  it('verifies a valid HS256 token and extracts the actor and roles', () => {
    expect(verify(signToken(validClaims()))).toEqual({
      actorId: 'user-1',
      roles: ['admin', 'cashier'],
    });
  });

  it('accepts an audience array containing the expected audience', () => {
    const token = signToken(validClaims({ aud: ['other-service', audience] }));
    expect(verify(token)).toEqual({
      actorId: 'user-1',
      roles: ['admin', 'cashier'],
    });
  });

  it('rejects an expired token', () => {
    const token = signToken(validClaims({ exp: 1_000 }));
    expect(verify(token)).toBeNull();
  });

  it('rejects a token without a numeric expiration claim', () => {
    const missingExp = validClaims();
    delete missingExp.exp;
    expect(verify(signToken(missingExp))).toBeNull();
    expect(verify(signToken(validClaims({ exp: '2000000000' })))).toBeNull();
  });

  it('rejects a token with the wrong or missing issuer', () => {
    expect(verify(signToken(validClaims({ iss: 'other-issuer' })))).toBeNull();
    const missingIssuer = validClaims();
    delete missingIssuer.iss;
    expect(verify(signToken(missingIssuer))).toBeNull();
  });

  it('rejects a token with the wrong or missing audience', () => {
    expect(verify(signToken(validClaims({ aud: 'other-audience' })))).toBeNull();
    const missingAudience = validClaims();
    delete missingAudience.aud;
    expect(verify(signToken(missingAudience))).toBeNull();
  });

  it('rejects a token signed with another secret', () => {
    const token = signToken(validClaims(), 'other-secret');
    expect(verify(token)).toBeNull();
  });

  it('rejects a tampered payload', () => {
    const token = signToken(validClaims());
    const [header, , signature] = token.split('.');
    const tampered = `${header ?? ''}.${base64url(validClaims({ sub: 'admin' }))}.${signature ?? ''}`;
    expect(verify(tampered)).toBeNull();
  });

  it('rejects non-HS256 algorithms and malformed tokens', () => {
    const token = signToken(validClaims(), secret, { alg: 'none' });
    expect(verify(token)).toBeNull();
    expect(verify('not-a-token')).toBeNull();
  });

  it('uses the default issuer and audience when explicit verification options are omitted', () => {
    const token = signToken({
      sub: 'user-1',
      exp: Math.floor(Date.now() / 1000) + 600,
      iss: DEFAULT_JWT_ISSUER,
      aud: DEFAULT_JWT_AUDIENCE,
    });
    expect(verifyHs256Token(token, secret)).toEqual({ actorId: 'user-1', roles: [] });
  });

  it('fails closed when JWT settings are absent', () => {
    const configService = { get: jest.fn(() => null) } as unknown as ConfigService;
    const verifier = new JwtVerifier(configService);
    expect(
      verifier.verify(
        signToken(validClaims({ iss: DEFAULT_JWT_ISSUER, aud: DEFAULT_JWT_AUDIENCE })),
      ),
    ).toBeNull();
  });

  it('verifies through the configured secret, issuer, and audience', () => {
    const configService = {
      get: jest.fn((key: string) => {
        if (key === 'auth.jwtSecret') return secret;
        if (key === 'auth.jwtIssuer') return issuer;
        if (key === 'auth.jwtAudience') return audience;
        return undefined;
      }),
    } as unknown as ConfigService;
    const verifier = new JwtVerifier(configService);

    expect(verifier.verify(signToken(validClaims({ roles: 'admin cashier' })))).toEqual({
      actorId: 'user-1',
      roles: ['admin', 'cashier'],
    });
  });
});
