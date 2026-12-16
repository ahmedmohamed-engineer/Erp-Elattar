/* eslint-disable @typescript-eslint/unbound-method */
import type { DatabaseService } from '../../database/database.service';
import { PostgresTransactionRunner } from './postgres-transaction-runner';
import type { PoolClient } from 'pg';
import type { TransactionContext } from './transaction-runner';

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
});
