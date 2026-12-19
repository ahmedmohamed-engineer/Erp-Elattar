import { createHmac } from 'node:crypto';
import type { ConfigService } from '@nestjs/config';
import { JwtVerifier, verifyHs256Token } from './jwt-verifier';

const secret = 'test-secret';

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

describe('JwtVerifier', () => {
  it('verifies a valid HS256 token and extracts the actor and roles', () => {
    const token = signToken({ sub: 'user-1', roles: ['admin', 'cashier'], exp: 2_000_000_000 });

    expect(verifyHs256Token(token, secret, 1_000_000_000)).toEqual({
      actorId: 'user-1',
      roles: ['admin', 'cashier'],
    });
  });

  it('rejects an expired token', () => {
    const token = signToken({ sub: 'user-1', exp: 1_000 });

    expect(verifyHs256Token(token, secret, 2_000)).toBeNull();
  });

  it('rejects a token signed with another secret', () => {
    const token = signToken({ sub: 'user-1' }, 'other-secret');

    expect(verifyHs256Token(token, secret)).toBeNull();
  });

  it('rejects a tampered payload', () => {
    const token = signToken({ sub: 'user-1' });
    const [header, , signature] = token.split('.');
    const tampered = `${header ?? ''}.${base64url({ sub: 'admin' })}.${signature ?? ''}`;

    expect(verifyHs256Token(tampered, secret)).toBeNull();
  });

  it('rejects non-HS256 algorithms and malformed tokens', () => {
    const token = signToken({ sub: 'user-1' }, secret, { alg: 'none' });

    expect(verifyHs256Token(token, secret)).toBeNull();
    expect(verifyHs256Token('not-a-token', secret)).toBeNull();
  });

  it('fails closed when no JWT secret is configured', () => {
    const configService = { get: jest.fn(() => null) } as unknown as ConfigService;
    const verifier = new JwtVerifier(configService);

    expect(verifier.verify(signToken({ sub: 'user-1' }))).toBeNull();
  });

  it('verifies through the configured secret', () => {
    const configService = {
      get: jest.fn((key: string) => (key === 'auth.jwtSecret' ? secret : undefined)),
    } as unknown as ConfigService;
    const verifier = new JwtVerifier(configService);

    expect(verifier.verify(signToken({ sub: 'user-1', roles: 'admin cashier' }))).toEqual({
      actorId: 'user-1',
      roles: ['admin', 'cashier'],
    });
  });
});
