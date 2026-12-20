import type { PoolClient } from 'pg';
import { DomainValidationException } from '../exceptions/domain-exceptions';
import { resolveActorId } from './actor';

const client = {} as PoolClient;

describe('resolveActorId', () => {
  it('prefers the transaction actor over a request fallback', () => {
    expect(resolveActorId({ id: 'tx-1', client, actorId: 'actor-1' }, 'fallback-actor')).toBe(
      'actor-1',
    );
  });

  it('uses the fallback actor when fallback is allowed', () => {
    expect(resolveActorId({ id: 'tx-1', client }, 'fallback-actor')).toBe('fallback-actor');
    expect(resolveActorId({ id: 'tx-1', client, allowActorFallback: true }, 'fallback-actor')).toBe(
      'fallback-actor',
    );
  });

  it('rejects the fallback actor when fallback is disallowed', () => {
    expect(() =>
      resolveActorId({ id: 'tx-1', client, allowActorFallback: false }, 'fallback-actor'),
    ).toThrow(DomainValidationException);
  });

  it('requires an authenticated actor when no actor exists', () => {
    expect(() => resolveActorId({ id: 'tx-1', client })).toThrow(DomainValidationException);
  });
});
