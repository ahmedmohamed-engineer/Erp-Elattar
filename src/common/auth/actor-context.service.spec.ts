import type { ActorContext } from './actor-context';
import { ActorContextService } from './actor-context.service';

const actor: ActorContext = {
  actorId: 'user-1',
  roles: ['admin'],
  authSource: 'jwt',
  requestId: 'req-1',
};

const otherActor: ActorContext = { ...actor, actorId: 'user-2', roles: ['cashier'] };

function tick(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

describe('ActorContextService', () => {
  const service = new ActorContextService();

  it('propagates the context through synchronous and asynchronous work', async () => {
    expect(service.get()).toBeUndefined();

    await service.run(actor, async () => {
      expect(service.get()).toEqual(actor);
      expect(service.getActorId()).toBe('user-1');
      expect(service.hasRole('admin')).toBe(true);
      expect(service.hasRole('cashier')).toBe(false);

      await tick();
      expect(service.getActorId()).toBe('user-1');
    });

    expect(service.get()).toBeUndefined();
  });

  it('isolates concurrent runs', async () => {
    const results = await Promise.all([
      service.run(actor, async () => {
        await tick();
        return service.getActorId();
      }),
      service.run(otherActor, async () => {
        await tick();
        return service.getActorId();
      }),
    ]);

    expect(results).toEqual(['user-1', 'user-2']);
  });

  it('nested runs override and then restore the outer context', () => {
    service.run(actor, () => {
      service.run(otherActor, () => {
        expect(service.getActorId()).toBe('user-2');
      });
      expect(service.getActorId()).toBe('user-1');
    });
  });
});
