import {
  ForbiddenException,
  Logger,
  UnauthorizedException,
  type ExecutionContext,
} from '@nestjs/common';
import type { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import type { AuthorizationRecord } from '../../modules/auth/repositories/active-user.repository';
import type { ActiveUserService } from '../../modules/auth/services/active-user.service';
import type { ActorContext } from './actor-context';
import type { ActorContextService } from './actor-context.service';
import { ActorGuard } from './actor.guard';
import { IS_PUBLIC_KEY, PERMISSIONS_KEY, REQUIRE_ACTOR_KEY } from './auth.decorators';
import { PERMISSIONS } from './permissions';
import type { RequestContextService } from '../observability/request-context.service';

class TestController {}

function handler(): void {}

const actor: ActorContext = {
  actorId: 'user-1',
  tokenVersion: 2,
  authSource: 'jwt',
  requestId: 'req-1',
};

const authorization: AuthorizationRecord = {
  isActive: true,
  tokenVersion: 2,
  roleCode: 'cashier',
  permissions: [PERMISSIONS.SALES_WRITE],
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
  currentAuthorization: AuthorizationRecord | null = authorization,
  requestContextService?: RequestContextService,
): { guard: ActorGuard; getAuthorization: jest.Mock } {
  const reflector = {
    getAllAndOverride: jest.fn((key: string) => metadata[key]),
  } as unknown as Reflector;
  const actorContextService = {
    get: jest.fn(() => currentActor),
  } as unknown as ActorContextService;
  const getAuthorization = jest.fn().mockResolvedValue(currentAuthorization);
  const activeUserService = { getAuthorization } as unknown as ActiveUserService;
  const guard = new ActorGuard(
    reflector,
    actorContextService,
    activeUserService,
    requestContextService,
  );
  return { guard, getAuthorization };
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

  it('allows public routes without loading authorization', async () => {
    const { guard, getAuthorization } = createGuard({ [IS_PUBLIC_KEY]: true });
    await expect(guard.canActivate(createContext())).resolves.toBe(true);
    expect(getAuthorization).not.toHaveBeenCalled();
  });

  it('rejects unauthenticated requests with 401', async () => {
    const { guard, getAuthorization } = createGuard({});
    await expect(guard.canActivate(createContext())).rejects.toThrow(UnauthorizedException);
    expect(getAuthorization).not.toHaveBeenCalled();
  });

  it('rejects a @RequireActor route without an actor even when the class is public', async () => {
    const { guard } = createGuard({ [IS_PUBLIC_KEY]: true, [REQUIRE_ACTOR_KEY]: true });
    await expect(guard.canActivate(createContext())).rejects.toThrow(UnauthorizedException);
  });

  it('rejects a missing, inactive, or disabled actor with 403', async () => {
    await expect(createGuard({}, actor, null).guard.canActivate(createContext())).rejects.toThrow(
      ForbiddenException,
    );
    await expect(
      createGuard({}, actor, { ...authorization, isActive: false }).guard.canActivate(
        createContext(),
      ),
    ).rejects.toThrow(ForbiddenException);
  });

  it('rejects a stale token with 401', async () => {
    const { guard } = createGuard({}, actor, { ...authorization, tokenVersion: 1 });
    await expect(guard.canActivate(createContext())).rejects.toThrow(UnauthorizedException);
  });

  it('rejects a missing permission with 403', async () => {
    const { guard } = createGuard(
      { [PERMISSIONS_KEY]: [PERMISSIONS.CATALOG_WRITE] },
      actor,
      authorization,
    );
    await expect(guard.canActivate(createContext())).rejects.toThrow(ForbiddenException);
  });

  it('allows an actor holding all required permissions', async () => {
    const { guard } = createGuard(
      { [PERMISSIONS_KEY]: [PERMISSIONS.SALES_WRITE] },
      actor,
      authorization,
    );
    await expect(guard.canActivate(createContext())).resolves.toBe(true);
  });

  it('allows an active authenticated actor when no permissions are required', async () => {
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
    const { guard } = createGuard({}, undefined, authorization, requestContextService);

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

  it('logs stale-token, inactive-actor, and insufficient-permission rejections safely', async () => {
    await expect(
      createGuard({}, actor, { ...authorization, tokenVersion: 1 }).guard.canActivate(
        createContext(),
      ),
    ).rejects.toThrow(UnauthorizedException);
    expect(JSON.parse(capturedWarnings[0] ?? '')).toMatchObject({
      statusCode: 401,
      reason: 'STALE_TOKEN',
      actorId: 'user-1',
    });

    await expect(
      createGuard({}, actor, { ...authorization, isActive: false }).guard.canActivate(
        createContext({
          headers: {
            authorization: 'Bearer inactive-secret',
            'x-request-id': 'req-inactive',
          },
        }),
      ),
    ).rejects.toThrow(ForbiddenException);

    const inactiveLog = capturedWarnings[1] ?? '';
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

    await expect(
      createGuard({ [PERMISSIONS_KEY]: [PERMISSIONS.AUTH_USERS_MANAGE] }, actor).guard.canActivate(
        createContext({
          method: 'GET',
          path: '/api/v1/auth/users',
          headers: {
            cookie: 'session=permission-secret-cookie',
            'x-request-id': 'req-permission',
          },
        }),
      ),
    ).rejects.toThrow(ForbiddenException);

    const permissionLog = capturedWarnings[2] ?? '';
    expect(permissionLog).not.toContain('permission-secret-cookie');
    expect(JSON.parse(permissionLog)).toMatchObject({
      requestId: 'req-permission',
      method: 'GET',
      path: '/api/v1/auth/users',
      statusCode: 403,
      actorId: 'user-1',
      authSource: 'jwt',
      errorCode: 'ForbiddenException',
      reason: 'INSUFFICIENT_PERMISSION',
      headers: { cookie: '[REDACTED]', 'x-request-id': 'req-permission' },
    });
  });
});
