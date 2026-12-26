import type { ConfigService } from '@nestjs/config';
import type { Request, Response } from 'express';
import type { ActorContext } from './actor-context';
import { ActorContextMiddleware } from './actor-context.middleware';
import type { ActorContextService } from './actor-context.service';
import type { JwtVerifier, VerifiedActor } from './jwt-verifier';

function createMiddleware(options: { nodeEnv: string; verifiedActor?: VerifiedActor | null }): {
  middleware: ActorContextMiddleware;
  run: jest.Mock<void, [ActorContext, () => void]>;
  next: jest.Mock;
  verify: jest.Mock;
} {
  const run = jest.fn<void, [ActorContext, () => void]>((_context, callback) => callback());
  const verify = jest.fn(() => options.verifiedActor ?? null);
  const configService = {
    get: jest.fn((key: string) => (key === 'nodeEnv' ? options.nodeEnv : undefined)),
  } as unknown as ConfigService;

  const middleware = new ActorContextMiddleware(
    { run } as unknown as ActorContextService,
    { verify } as unknown as JwtVerifier,
    configService,
  );

  return { middleware, run, next: jest.fn(), verify };
}

function createRequest(headers: Record<string, string>): Request {
  return { headers } as unknown as Request;
}

describe('ActorContextMiddleware', () => {
  it('binds a dev-header actor outside production without trusting role headers', () => {
    const { middleware, run, next } = createMiddleware({ nodeEnv: 'development' });

    middleware.use(
      createRequest({ 'x-actor-id': 'user-1', 'x-actor-roles': 'admin, cashier' }),
      {} as Response,
      next,
    );

    const context = run.mock.calls[0]?.[0];
    expect(context).toMatchObject({
      actorId: 'user-1',
      tokenVersion: 1,
      authSource: 'dev_header',
    });
    expect(context).not.toHaveProperty('roles');
    expect(context?.requestId).toEqual(expect.any(String));
    expect(next).toHaveBeenCalled();
  });

  it('ignores dev headers in production (fails closed)', () => {
    const { middleware, run, next } = createMiddleware({ nodeEnv: 'production' });

    middleware.use(createRequest({ 'x-actor-id': 'user-1' }), {} as Response, next);

    expect(run).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalled();
  });

  it('binds a verified JWT actor and token version', () => {
    const { middleware, run, verify, next } = createMiddleware({
      nodeEnv: 'production',
      verifiedActor: { actorId: 'user-2', tokenVersion: 4 },
    });

    middleware.use(
      createRequest({ authorization: 'Bearer token-1', 'x-request-id': 'req-9' }),
      {} as Response,
      next,
    );

    expect(verify).toHaveBeenCalledWith('token-1');
    const context = run.mock.calls[0]?.[0];
    expect(context).toMatchObject({
      actorId: 'user-2',
      tokenVersion: 4,
      authSource: 'jwt',
      requestId: 'req-9',
    });
  });

  it('does not bind an actor for an invalid bearer token', () => {
    const { middleware, run, next } = createMiddleware({
      nodeEnv: 'development',
      verifiedActor: null,
    });

    middleware.use(
      createRequest({ authorization: 'Bearer bad-token', 'x-actor-id': 'user-1' }),
      {} as Response,
      next,
    );

    expect(run).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalled();
  });
});
