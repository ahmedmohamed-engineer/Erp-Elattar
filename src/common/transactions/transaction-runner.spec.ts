/* eslint-disable @typescript-eslint/unbound-method */
import type { DatabaseService } from '../../database/database.service';
import type { ConfigService } from '@nestjs/config';
import { PostgresTransactionRunner } from './postgres-transaction-runner';
import type { PoolClient } from 'pg';
import type { TransactionContext } from './transaction-runner';
import type { ActorContextService } from '../auth/actor-context.service';

describe('PostgresTransactionRunner', () => {
  let runner: PostgresTransactionRunner;
  let dbService: DatabaseService;

  beforeAll(() => {
    const mockDbService = {
      withTransaction: jest
        .fn()
        .mockImplementation((work: (client: PoolClient) => Promise<string>) => {
          return work({} as PoolClient);
        }),
    };
    dbService = mockDbService as unknown as DatabaseService;
    runner = new PostgresTransactionRunner(dbService);
  });

  it('should call withTransaction and pass client', async () => {
    const mockClient = { id: 'mock-client' } as unknown as PoolClient;
    const work = jest.fn().mockImplementation((tx: TransactionContext) => {
      expect(tx.client).toBe(mockClient);
      return Promise.resolve('success');
    });

    // Update mock implementation to return mockClient
    (dbService.withTransaction as jest.Mock).mockImplementation(
      (workFn: (client: PoolClient) => Promise<string>) => {
        return workFn(mockClient);
      },
    );

    const result = await runner.run(work);

    expect(dbService.withTransaction).toHaveBeenCalled();
    expect(result).toBe('success');
  });

  it('propagates the current actor id into the transaction context', async () => {
    const actorContextService = {
      getActorId: () => 'actor-1',
    } as unknown as ActorContextService;
    const runnerWithActor = new PostgresTransactionRunner(dbService, actorContextService);
    const work = jest.fn().mockResolvedValue('ok');

    await runnerWithActor.run(work);

    expect(work).toHaveBeenCalledWith(expect.objectContaining({ actorId: 'actor-1' }));
  });

  it('prefers an explicitly passed actor id over the ambient actor', async () => {
    const actorContextService = {
      getActorId: () => 'actor-1',
    } as unknown as ActorContextService;
    const runnerWithActor = new PostgresTransactionRunner(dbService, actorContextService);
    const work = jest.fn().mockResolvedValue('ok');

    await runnerWithActor.run(work, { actorId: 'actor-2' });

    expect(work).toHaveBeenCalledWith(expect.objectContaining({ actorId: 'actor-2' }));
  });

  it('reuses the active transaction for nested runs', async () => {
    const callsBefore = (dbService.withTransaction as jest.Mock).mock.calls.length;
    let outerTx: TransactionContext | undefined;
    let innerTx: TransactionContext | undefined;

    await runner.run(async (tx) => {
      outerTx = tx;
      await runner.run((nested) => {
        innerTx = nested;
        return Promise.resolve();
      });
    });

    expect(innerTx).toBe(outerTx);
    expect((dbService.withTransaction as jest.Mock).mock.calls.length).toBe(callsBefore + 1);
  });

  it('disables DTO actor fallback only in production transactions', async () => {
    const productionConfig = {
      get: jest.fn((key: string) => (key === 'nodeEnv' ? 'production' : undefined)),
    } as unknown as ConfigService;
    const productionRunner = new PostgresTransactionRunner(dbService, undefined, productionConfig);
    const productionWork = jest.fn().mockResolvedValue('ok');

    await productionRunner.run(productionWork);

    expect(productionWork).toHaveBeenCalledWith(
      expect.objectContaining({ allowActorFallback: false }),
    );

    const developmentWork = jest.fn().mockResolvedValue('ok');
    await runner.run(developmentWork);

    expect(developmentWork).toHaveBeenCalledWith(
      expect.objectContaining({ allowActorFallback: true }),
    );
  });
});
