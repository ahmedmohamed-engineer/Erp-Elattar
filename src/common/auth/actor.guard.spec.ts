import {
  ForbiddenException,
  Logger,
  UnauthorizedException,
  type ExecutionContext,
} from '@nestjs/common';
import type { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import type { ActiveUserService } from '../../modules/auth/services/active-user.service';
import type { ActorContext } from './actor-context';
import type { ActorContextService } from './actor-context.service';
import { ActorGuard } from './actor.guard';
import { IS_PUBLIC_KEY, REQUIRE_ACTOR_KEY, ROLES_KEY } from './auth.decorators';
import type { RequestContextService } from '../observability/request-context.service';

class TestController {}

function handler(): void {}

const actor: ActorContext = {
  actorId: 'user-1',
  roles: ['cashier'],
  authSource: 'jwt',
  requestId: 'req-1',
};

function createContext(request: Partial<Request> = {}): ExecutionContext {
  const req = {
    method: 'POST',
    path: '/api/v1/catalog/items',
    headers: { 'x-request-id': 'req-1' },
    ...request,
  } as unknown as Request;
  return {
    getHandler: () => handler,
    getClass: () => TestController,
    switchToHttp: () => ({ getRequest: () => req }),
  } as unknown as ExecutionContext;
}

function createGuard(
  metadata: Record<string, unknown>,
  currentActor?: ActorContext,
  active = true,
  requestContextService?: RequestContextService,
): { guard: ActorGuard; isActive: jest.Mock } {
  const reflector = {
    getAllAndOverride: jest.fn((key: string) => metadata[key]),
  } as unknown as Reflector;
  const actorContextService = {
    get: jest.fn(() => currentActor),
  } as unknown as ActorContextService;
  const isActive = jest.fn().mockResolvedValue(active);
  const activeUserService = { isActive } as unknown as ActiveUserService;
  const guard = new ActorGuard(
    reflector,
    actorContextService,
    activeUserService,
    requestContextService,
  );
  return { guard, isActive };
}

describe('ActorGuard', () => {
  let capturedWarnings: string[];

  beforeEach(() => {
    capturedWarnings = [];
    jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation((message: unknown) => capturedWarnings.push(String(message)));
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('allows public routes without an actor', async () => {
    const { guard, isActive } = createGuard({ [IS_PUBLIC_KEY]: true });
    await expect(guard.canActivate(createContext())).resolves.toBe(true);
    expect(isActive).not.toHaveBeenCalled();
  });

  it('rejects unauthenticated requests with 401', async () => {
    const { guard } = createGuard({});
    await expect(guard.canActivate(createContext())).rejects.toThrow(UnauthorizedException);
  });

  it('rejects a @RequireActor route without an actor even when the class is public', async () => {
    const { guard } = createGuard({ [IS_PUBLIC_KEY]: true, [REQUIRE_ACTOR_KEY]: true });
    await expect(guard.canActivate(createContext())).rejects.toThrow(UnauthorizedException);
  });

  it('rejects an inactive or disabled actor with 403', async () => {
    const { guard } = createGuard({}, actor, false);
    await expect(guard.canActivate(createContext())).rejects.toThrow(ForbiddenException);
  });

  it('rejects a missing role with 403', async () => {
    const { guard } = createGuard({ [ROLES_KEY]: ['admin', 'manager'] }, actor);
    await expect(guard.canActivate(createContext())).rejects.toThrow(ForbiddenException);
  });

  it('allows an actor holding one of the required roles', async () => {
    const { guard } = createGuard({ [ROLES_KEY]: ['admin', 'cashier'] }, actor);
    await expect(guard.canActivate(createContext())).resolves.toBe(true);
  });

  it('allows an active authenticated actor when no roles are required', async () => {
    const { guard } = createGuard({}, actor);
    await expect(guard.canActivate(createContext())).resolves.toBe(true);
  });

  it('logs redacted 401 rejections with the request context ID', async () => {
    const requestContextService = {
      get: () => ({
        requestId: 'req-from-context',
        method: 'GET',
        path: '/ignored-context-path',
        startedAt: performance.now(),
      }),
    } as unknown as RequestContextService;
    const { guard } = createGuard({}, undefined, true, requestContextService);

    await expect(
      guard.canActivate(
        createContext({
          method: 'GET',
          path: '/api/v1/health/metrics',
          headers: {
            authorization: 'Bearer super-secret-token',
            cookie: 'session=super-secret-cookie',
            'x-request-id': 'req-header',
          },
        }),
      ),
    ).rejects.toThrow(UnauthorizedException);

    expect(capturedWarnings).toHaveLength(1);
    const logged = capturedWarnings[0] ?? '';
    expect(logged).not.toContain('super-secret-token');
    expect(logged).not.toContain('super-secret-cookie');
    expect(JSON.parse(logged)).toMatchObject({
      event: 'http_request',
      requestId: 'req-from-context',
      method: 'GET',
      path: '/api/v1/health/metrics',
      statusCode: 401,
      actorId: null,
      authSource: null,
      errorCode: 'UnauthorizedException',
      reason: 'AUTHENTICATION_REQUIRED',
      headers: {
        authorization: '[REDACTED]',
        cookie: '[REDACTED]',
        'x-request-id': 'req-header',
      },
    });
  });

  it('logs inactive-actor and insufficient-role 403 rejections with safe metadata', async () => {
    const inactiveGuard = createGuard({}, actor, false).guard;
    await expect(
      inactiveGuard.canActivate(
        createContext({
          headers: {
            authorization: 'Bearer inactive-secret',
            'x-request-id': 'req-inactive',
          },
        }),
      ),
    ).rejects.toThrow(ForbiddenException);

    expect(capturedWarnings).toHaveLength(1);
    const inactiveLog = capturedWarnings[0] ?? '';
    expect(inactiveLog).not.toContain('inactive-secret');
    expect(JSON.parse(inactiveLog)).toMatchObject({
      requestId: 'req-inactive',
      statusCode: 403,
      actorId: 'user-1',
      authSource: 'jwt',
      errorCode: 'ForbiddenException',
      reason: 'ACTOR_INACTIVE',
      headers: { authorization: '[REDACTED]', 'x-request-id': 'req-inactive' },
    });

    const roleGuard = createGuard({ [ROLES_KEY]: ['admin', 'manager'] }, actor).guard;
    await expect(
      roleGuard.canActivate(
        createContext({
          method: 'GET',
          path: '/api/v1/health/metrics',
          headers: {
            cookie: 'session=role-secret-cookie',
            'x-request-id': 'req-role',
          },
        }),
      ),
    ).rejects.toThrow(ForbiddenException);

    expect(capturedWarnings).toHaveLength(2);
    const roleLog = capturedWarnings[1] ?? '';
    expect(roleLog).not.toContain('role-secret-cookie');
    expect(JSON.parse(roleLog)).toMatchObject({
      requestId: 'req-role',
      method: 'GET',
      path: '/api/v1/health/metrics',
      statusCode: 403,
      actorId: 'user-1',
      authSource: 'jwt',
      errorCode: 'ForbiddenException',
      reason: 'INSUFFICIENT_ROLE',
      headers: { cookie: '[REDACTED]', 'x-request-id': 'req-role' },
    });
  });
});
