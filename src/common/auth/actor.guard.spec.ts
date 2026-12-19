import { ForbiddenException, UnauthorizedException, type ExecutionContext } from '@nestjs/common';
import type { Reflector } from '@nestjs/core';
import type { ActorContext } from './actor-context';
import type { ActorContextService } from './actor-context.service';
import { ActorGuard } from './actor.guard';
import { IS_PUBLIC_KEY, REQUIRE_ACTOR_KEY, ROLES_KEY } from './auth.decorators';

class TestController {}

function handler(): void {}

const actor: ActorContext = {
  actorId: 'user-1',
  roles: ['cashier'],
  authSource: 'jwt',
  requestId: 'req-1',
};

function createContext(): ExecutionContext {
  return {
    getHandler: () => handler,
    getClass: () => TestController,
  } as unknown as ExecutionContext;
}

function createGuard(metadata: Record<string, unknown>, currentActor?: ActorContext): ActorGuard {
  const reflector = {
    getAllAndOverride: jest.fn((key: string) => metadata[key]),
  } as unknown as Reflector;
  const actorContextService = {
    get: jest.fn(() => currentActor),
  } as unknown as ActorContextService;
  return new ActorGuard(reflector, actorContextService);
}

describe('ActorGuard', () => {
  it('allows public routes without an actor', () => {
    const guard = createGuard({ [IS_PUBLIC_KEY]: true });
    expect(guard.canActivate(createContext())).toBe(true);
  });

  it('rejects unauthenticated requests with 401', () => {
    const guard = createGuard({});
    expect(() => guard.canActivate(createContext())).toThrow(UnauthorizedException);
  });

  it('rejects a @RequireActor route without an actor even when the class is public', () => {
    const guard = createGuard({ [IS_PUBLIC_KEY]: true, [REQUIRE_ACTOR_KEY]: true });
    expect(() => guard.canActivate(createContext())).toThrow(UnauthorizedException);
  });

  it('rejects a missing role with 403', () => {
    const guard = createGuard({ [ROLES_KEY]: ['admin', 'manager'] }, actor);
    expect(() => guard.canActivate(createContext())).toThrow(ForbiddenException);
  });

  it('allows an actor holding one of the required roles', () => {
    const guard = createGuard({ [ROLES_KEY]: ['admin', 'cashier'] }, actor);
    expect(guard.canActivate(createContext())).toBe(true);
  });

  it('allows an authenticated actor when no roles are required', () => {
    const guard = createGuard({}, actor);
    expect(guard.canActivate(createContext())).toBe(true);
  });
});
