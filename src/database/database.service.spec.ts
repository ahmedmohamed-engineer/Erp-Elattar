import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { Pool } from 'pg';
import type { DatabaseConfig } from '../config/configuration';
import { DATABASE_POOL } from './database.constants';
import { DatabaseModule } from './database.module';
import { DatabaseService } from './database.service';

jest.mock('pg', () => ({
  Pool: jest.fn(),
}));

interface FakePool {
  on: jest.Mock;
  end: jest.Mock;
  query: jest.Mock;
  connect: jest.Mock;
}

const PoolMock = Pool as unknown as jest.Mock;

const config: DatabaseConfig = {
  host: 'localhost',
  port: 5432,
  user: 'atara_user',
  password: 'atara_pass',
  name: 'atara_erp',
  poolMax: 10,
  ssl: false,
};

function createFakePool(): FakePool {
  const fakePool: FakePool = {
    on: jest.fn(),
    end: jest.fn().mockResolvedValue(undefined),
    query: jest.fn().mockResolvedValue({ rows: [] }),
    connect: jest.fn(),
  };

  PoolMock.mockImplementation(() => fakePool);
  return fakePool;
}

describe('DatabaseService singleton', () => {
  beforeEach(() => {
    PoolMock.mockReset();
  });

  afterEach(async () => {
    await DatabaseService.closeInstance();
    PoolMock.mockReset();
  });

  it('returns the exact same instance for repeated and concurrent calls', async () => {
    const fakePool = createFakePool();

    const instances = await Promise.all(
      Array.from({ length: 25 }, async () => {
        await Promise.resolve();
        return DatabaseService.getInstance(config);
      }),
    );
    const first = instances[0];

    expect(first).toBeDefined();
    expect(instances.every((instance) => instance === first)).toBe(true);
    expect(new Set(instances).size).toBe(1);
    expect(first?.pool).toBe(fakePool);

    expect(PoolMock).toHaveBeenCalledTimes(1);
    expect(PoolMock).toHaveBeenCalledWith({
      host: config.host,
      port: config.port,
      user: config.user,
      password: config.password,
      database: config.name,
      max: config.poolMax,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 5_000,
      application_name: 'atara-erp',
      ssl: undefined,
    });
    expect(PoolMock.mock.instances).toHaveLength(1);
    expect(fakePool.on).toHaveBeenCalledTimes(1);
    expect(fakePool.connect).not.toHaveBeenCalled();
    expect(fakePool.query).not.toHaveBeenCalled();
  });

  it('closes the pool once and resets the singleton reference', async () => {
    const firstPool = createFakePool();
    const first = DatabaseService.getInstance(config);

    expect(first.pool).toBe(firstPool);

    await first.close();
    expect(firstPool.end).toHaveBeenCalledTimes(1);

    await first.close();
    expect(firstPool.end).toHaveBeenCalledTimes(1);

    expect(() => DatabaseService.getInstance()).toThrow(
      'DatabaseService has not been initialized. Provide database configuration on the first getInstance() call.',
    );

    const secondPool = createFakePool();
    const second = DatabaseService.getInstance(config);

    expect(second).not.toBe(first);
    expect(second.pool).toBe(secondPool);
    expect(PoolMock).toHaveBeenCalledTimes(2);
  });

  it('uses the same singleton when resolved through DatabaseModule', async () => {
    const fakePool = createFakePool();
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          load: [() => ({ database: config })],
        }),
        DatabaseModule,
      ],
    }).compile();

    const service = moduleRef.get(DatabaseService);
    const pool = moduleRef.get<Pool>(DATABASE_POOL);

    expect(service).toBe(DatabaseService.getInstance(config));
    expect(pool).toBe(fakePool);
    expect(PoolMock).toHaveBeenCalledTimes(1);
    expect(fakePool.connect).not.toHaveBeenCalled();

    await moduleRef.close();

    expect(fakePool.end).toHaveBeenCalledTimes(1);
    expect(() => DatabaseService.getInstance()).toThrow(
      'DatabaseService has not been initialized. Provide database configuration on the first getInstance() call.',
    );
  });
});
