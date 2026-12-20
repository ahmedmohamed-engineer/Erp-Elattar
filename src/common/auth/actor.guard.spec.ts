import { ForbiddenException, UnauthorizedException, type ExecutionContext } from '@nestjs/common';
import type { Reflector } from '@nestjs/core';
import type { ActiveUserService } from '../../modules/auth/services/active-user.service';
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

function createGuard(
  metadata: Record<string, unknown>,
  currentActor?: ActorContext,
  active = true,
): { guard: ActorGuard; isActive: jest.Mock } {
  const reflector = {
    getAllAndOverride: jest.fn((key: string) => metadata[key]),
  } as unknown as Reflector;
  const actorContextService = {
    get: jest.fn(() => currentActor),
  } as unknown as ActorContextService;
  const isActive = jest.fn().mockResolvedValue(active);
  const activeUserService = { isActive } as unknown as ActiveUserService;
  const guard = new ActorGuard(reflector, actorContextService, activeUserService);
  return { guard, isActive };
}

describe('ActorGuard', () => {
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
});
