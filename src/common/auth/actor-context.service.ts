import { AsyncLocalStorage } from 'node:async_hooks';
import { Injectable } from '@nestjs/common';
import type { ActorContext } from './actor-context';

@Injectable()
export class ActorContextService {
  private readonly storage = new AsyncLocalStorage<ActorContext>();

  run<T>(context: ActorContext, callback: () => T): T {
    return this.storage.run(context, callback);
  }

  get(): ActorContext | undefined {
    return this.storage.getStore();
  }

  getActorId(): string | undefined {
    return this.storage.getStore()?.actorId;
  }

  hasRole(role: string): boolean {
    return this.storage.getStore()?.roles.includes(role) ?? false;
  }
}
