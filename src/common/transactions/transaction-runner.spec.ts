/* eslint-disable @typescript-eslint/unbound-method */
import type { DatabaseService } from '../../database/database.service';
import type { ConfigService } from '@nestjs/config';
import { PostgresTransactionRunner } from './postgres-transaction-runner';
import type { PoolClient } from 'pg';
import type { TransactionContext } from './transaction-runner';
import type { ActorContextService } from '../auth/actor-context.service';
import { ConcurrentModificationException } from '../exceptions/domain-exceptions';
import { OperationalMetricsService } from '../observability/operational-metrics.service';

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

  describe('transient retry policy', () => {
    function createRetryRunner(metricsService?: OperationalMetricsService): {
      retryRunner: PostgresTransactionRunner;
      withTransaction: jest.Mock;
    } {
      const withTransaction = jest
        .fn()
        .mockImplementation((workFn: (client: PoolClient) => Promise<unknown>) =>
          workFn({} as PoolClient),
        );
      const retryRunner = new PostgresTransactionRunner(
        {
          withTransaction,
        } as unknown as DatabaseService,
        undefined,
        undefined,
        metricsService,
      );
      return { retryRunner, withTransaction };
    }

    it('retries raw PostgreSQL serialization and deadlock errors', async () => {
      for (const code of ['40001', '40P01']) {
        const { retryRunner, withTransaction } = createRetryRunner();
        const work = jest
          .fn()
          .mockRejectedValueOnce(Object.assign(new Error('transient'), { code }))
          .mockResolvedValueOnce('recovered');

        await expect(retryRunner.run(work)).resolves.toBe('recovered');
        expect(work).toHaveBeenCalledTimes(2);
        expect(withTransaction).toHaveBeenCalledTimes(2);
      }
    });

    it('retries mapped concurrent modification exceptions carrying transient SQLSTATEs', async () => {
      for (const sqlState of ['40001', '40P01']) {
        const { retryRunner } = createRetryRunner();
        const work = jest
          .fn()
          .mockRejectedValueOnce(
            new ConcurrentModificationException('concurrent update', { sqlState }),
          )
          .mockResolvedValueOnce('recovered');

        await expect(retryRunner.run(work)).resolves.toBe('recovered');
        expect(work).toHaveBeenCalledTimes(2);
      }
    });

    it('does not retry business or constraint errors', async () => {
      const { retryRunner } = createRetryRunner();
      const rawConstraint = jest
        .fn()
        .mockRejectedValue(Object.assign(new Error('unique violation'), { code: '23505' }));
      await expect(retryRunner.run(rawConstraint)).rejects.toMatchObject({ code: '23505' });
      expect(rawConstraint).toHaveBeenCalledTimes(1);

      const mappedConstraint = jest
        .fn()
        .mockRejectedValue(
          new ConcurrentModificationException('concurrent update', { sqlState: '23505' }),
        );
      await expect(retryRunner.run(mappedConstraint)).rejects.toBeInstanceOf(
        ConcurrentModificationException,
      );
      expect(mappedConstraint).toHaveBeenCalledTimes(1);

      const unmappedConcurrent = jest.fn().mockRejectedValue(new ConcurrentModificationException());
      await expect(retryRunner.run(unmappedConcurrent)).rejects.toBeInstanceOf(
        ConcurrentModificationException,
      );
      expect(unmappedConcurrent).toHaveBeenCalledTimes(1);
    });

    it('stops after three attempts when transient errors persist', async () => {
      const { retryRunner, withTransaction } = createRetryRunner();
      const work = jest
        .fn()
        .mockRejectedValue(Object.assign(new Error('serialization failure'), { code: '40001' }));

      await expect(retryRunner.run(work)).rejects.toMatchObject({ code: '40001' });
      expect(work).toHaveBeenCalledTimes(3);
      expect(withTransaction).toHaveBeenCalledTimes(3);
    });

    it('re-executes nested work inside each outer retry attempt with fresh contexts', async () => {
      const { retryRunner, withTransaction } = createRetryRunner();
      const contextIds: string[] = [];
      let attempts = 0;
      let nestedCalls = 0;

      const result = await retryRunner.run((outer) => {
        attempts += 1;
        contextIds.push(outer.id);
        return retryRunner.run((inner) => {
          expect(inner).toBe(outer);
          nestedCalls += 1;
          if (attempts === 1) {
            return Promise.reject(
              Object.assign(new Error('serialization failure'), { code: '40001' }),
            );
          }
          return Promise.resolve('nested-ok');
        });
      });

      expect(result).toBe('nested-ok');
      expect(attempts).toBe(2);
      expect(nestedCalls).toBe(2);
      expect(new Set(contextIds).size).toBe(2);
      expect(withTransaction).toHaveBeenCalledTimes(2);
    });

    it('preserves resolved actor and options across retries', async () => {
      const { withTransaction } = createRetryRunner();
      const actorContextService = {
        getActorId: () => 'actor-1',
      } as unknown as ActorContextService;
      const actorRunner = new PostgresTransactionRunner(
        { withTransaction } as unknown as DatabaseService,
        actorContextService,
      );
      const contexts: TransactionContext[] = [];
      const work = jest.fn((tx: TransactionContext): Promise<string> => {
        contexts.push(tx);
        if (contexts.length === 1) {
          return Promise.reject(Object.assign(new Error('deadlock'), { code: '40P01' }));
        }
        return Promise.resolve('ok');
      });

      await actorRunner.run(work, { actorId: 'actor-2', isolationLevel: 'SERIALIZABLE' });

      expect(contexts).toHaveLength(2);
      expect(contexts.every((tx) => tx.actorId === 'actor-2')).toBe(true);
      const calls = withTransaction.mock.calls as Array<
        [unknown, { isolationLevel?: string } | undefined]
      >;
      expect(calls.every((call) => call[1]?.isolationLevel === 'SERIALIZABLE')).toBe(true);
    });
    it('records retry counts and exhaustion telemetry', async () => {
      const metricsService = new OperationalMetricsService();
      const { retryRunner } = createRetryRunner(metricsService);
      const work = jest
        .fn()
        .mockRejectedValueOnce(Object.assign(new Error('serialization failure'), { code: '40001' }))
        .mockResolvedValueOnce('recovered');

      await expect(retryRunner.run(work)).resolves.toBe('recovered');
      const snapshot = metricsService.snapshot().transactions;
      expect(snapshot).toMatchObject({
        attempts: 2,
        retries: 1,
        exhausted: 0,
        lastRetryAttempt: 1,
      });
      expect(typeof snapshot.lastRetryDelayMs).toBe('number');
      expect(typeof snapshot.lastRetryAt).toBe('string');

      const exhaustedWork = jest
        .fn()
        .mockRejectedValue(Object.assign(new Error('deadlock'), { code: '40P01' }));
      await expect(retryRunner.run(exhaustedWork)).rejects.toMatchObject({ code: '40P01' });
      expect(metricsService.snapshot().transactions).toMatchObject({
        attempts: 5,
        retries: 3,
        exhausted: 1,
      });
    });
  });
});
