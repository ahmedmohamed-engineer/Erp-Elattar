import {
  BadRequestException,
  ConflictException,
  type CallHandler,
  type ExecutionContext,
} from '@nestjs/common';
import type { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { lastValueFrom, of, throwError, type Observable } from 'rxjs';
import type { PoolClient } from 'pg';
import { DuplicateResourceException } from '../exceptions/domain-exceptions';
import type {
  TransactionContext,
  TransactionOptions,
  TransactionRunner,
} from '../transactions/transaction-runner';
import { IdempotencyInterceptor } from './idempotency.interceptor';
import type { IdempotencyClaim, IdempotencyService } from './idempotency.service';
import { computeRequestHash } from './request-hash';

type Mocked<T> = { [K in keyof T]: jest.Mock };

class FakeTransactionRunner implements TransactionRunner {
  readonly client = { query: jest.fn() } as unknown as PoolClient;
  readonly contexts: TransactionContext[] = [];

  async run<T>(
    work: (tx: TransactionContext) => Promise<T>,
    _options?: TransactionOptions,
  ): Promise<T> {
    const context: TransactionContext = {
      id: `tx-${this.contexts.length + 1}`,
      client: this.client,
    };
    this.contexts.push(context);
    const result = await work(context);
    return result;
  }
}

class TestController {}

function handler(): void {}

function createContext(request: Partial<Request>): ExecutionContext {
  return {
    switchToHttp: () => ({ getRequest: () => request }),
    getClass: () => TestController,
    getHandler: () => handler,
  } as unknown as ExecutionContext;
}

function createRequest(overrides: Partial<Request> = {}): Partial<Request> {
  return {
    method: 'POST',
    path: '/api/v1/treasury/payments',
    headers: { 'idempotency-key': 'key-1' },
    body: { amount: '10.0000' },
    ...overrides,
  };
}

function claimResult(overrides: Partial<IdempotencyClaim> = {}): IdempotencyClaim {
  return {
    id: 'idem-1',
    status: 'IN_PROGRESS',
    claimed: true,
    resourceType: null,
    resourceId: null,
    responseBody: null,
    ...overrides,
  };
}

describe('IdempotencyInterceptor', () => {
  let interceptor: IdempotencyInterceptor;
  let idempotencyService: Mocked<IdempotencyService>;
  let reflector: { getAllAndOverride: jest.Mock };
  let transactionRunner: FakeTransactionRunner;

  beforeEach(() => {
    transactionRunner = new FakeTransactionRunner();
    idempotencyService = { claim: jest.fn(), complete: jest.fn(), fail: jest.fn() };
    reflector = { getAllAndOverride: jest.fn().mockReturnValue(true) };
    interceptor = new IdempotencyInterceptor(
      transactionRunner,
      idempotencyService,
      reflector as unknown as Reflector,
    );
    idempotencyService.claim.mockResolvedValue(claimResult());
    idempotencyService.complete.mockResolvedValue(undefined);
    idempotencyService.fail.mockResolvedValue(undefined);
  });

  it('passes through when the route is not marked @Idempotent', async () => {
    reflector.getAllAndOverride.mockReturnValue(false);
    const handle = jest.fn(() => of('ok'));
    const next = { handle } as unknown as CallHandler<unknown>;

    const observable = await interceptor.intercept(createContext(createRequest()), next);
    const result = await lastValueFrom(observable);

    expect(result).toBe('ok');
    expect(handle).toHaveBeenCalled();
    expect(idempotencyService.claim).not.toHaveBeenCalled();
  });

  it('rejects a missing idempotency key', async () => {
    const next = { handle: jest.fn(() => of('ok')) } as unknown as CallHandler<unknown>;

    await expect(
      interceptor.intercept(createContext(createRequest({ headers: {} })), next),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(idempotencyService.claim).not.toHaveBeenCalled();
  });

  it('rejects a blank idempotency key', async () => {
    const next = { handle: jest.fn(() => of('ok')) } as unknown as CallHandler<unknown>;

    await expect(
      interceptor.intercept(
        createContext(createRequest({ headers: { 'idempotency-key': '   ' } })),
        next,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('claims the key scoped to the handler with a deterministic hash', async () => {
    const next = { handle: jest.fn(() => of('ok')) } as unknown as CallHandler<unknown>;

    const observable = await interceptor.intercept(createContext(createRequest()), next);
    await lastValueFrom(observable);

    expect(idempotencyService.claim).toHaveBeenCalledWith(
      'TestController.handler',
      'key-1',
      expect.stringMatching(/^[a-f0-9]{64}$/),
      transactionRunner.client,
    );
  });

  it('replays a completed response without executing the handler', async () => {
    const cached = { success: true, data: { paymentId: 'payment-1' } };
    idempotencyService.claim.mockResolvedValue(
      claimResult({ claimed: false, status: 'COMPLETED', responseBody: cached }),
    );
    const handle = jest.fn(() => of('fresh'));
    const next = { handle } as unknown as CallHandler<unknown>;

    const observable = await interceptor.intercept(createContext(createRequest()), next);
    const result = await lastValueFrom(observable);

    expect(result).toEqual(cached);
    expect(handle).not.toHaveBeenCalled();
    expect(idempotencyService.complete).not.toHaveBeenCalled();
    expect(idempotencyService.fail).not.toHaveBeenCalled();
  });

  it('rejects a reused key with a different request hash', async () => {
    idempotencyService.claim.mockRejectedValue(
      new DuplicateResourceException('Idempotency key', 'request_hash', 'other-hash'),
    );
    const next = { handle: jest.fn(() => of('ok')) } as unknown as CallHandler<unknown>;

    await expect(
      interceptor.intercept(createContext(createRequest()), next),
    ).rejects.toBeInstanceOf(DuplicateResourceException);
  });

  it('rejects while the same key is still in progress', async () => {
    idempotencyService.claim.mockResolvedValue(
      claimResult({ claimed: false, status: 'IN_PROGRESS' }),
    );
    const next = { handle: jest.fn(() => of('ok')) } as unknown as CallHandler<unknown>;

    await expect(
      interceptor.intercept(createContext(createRequest()), next),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('rejects when the previous request with the key failed', async () => {
    idempotencyService.claim.mockResolvedValue(claimResult({ claimed: false, status: 'FAILED' }));
    const next = { handle: jest.fn(() => of('ok')) } as unknown as CallHandler<unknown>;

    await expect(
      interceptor.intercept(createContext(createRequest()), next),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('completes the claim with the handler response', async () => {
    const body = { success: true, data: { paymentId: 'payment-1' } };
    const next = { handle: jest.fn(() => of(body)) } as unknown as CallHandler<unknown>;

    const observable = await interceptor.intercept(createContext(createRequest()), next);
    const result = await lastValueFrom(observable);

    expect(result).toEqual(body);
    expect(idempotencyService.complete).toHaveBeenCalledWith(
      'idem-1',
      { responseBody: body },
      transactionRunner.client,
    );
    expect(idempotencyService.fail).not.toHaveBeenCalled();
  });

  it('marks the claim failed and propagates handler errors without caching', async () => {
    const handlerError = new Error('posting failed');
    const next = {
      handle: jest.fn(() => throwError(() => handlerError) as Observable<unknown>),
    } as unknown as CallHandler<unknown>;

    const observable = await interceptor.intercept(createContext(createRequest()), next);

    await expect(lastValueFrom(observable)).rejects.toBe(handlerError);
    expect(idempotencyService.fail).toHaveBeenCalledWith('idem-1', transactionRunner.client);
    expect(idempotencyService.complete).not.toHaveBeenCalled();
  });
});

describe('computeRequestHash', () => {
  it('is deterministic across key order, casing, and path normalization', () => {
    const first = computeRequestHash({
      method: 'post',
      path: '/api//v1/treasury/payments/',
      body: { b: 1, a: [2, { d: 4, c: 3 }] },
    });
    const second = computeRequestHash({
      method: 'POST',
      path: '/api/v1/treasury/payments',
      body: { a: [2, { c: 3, d: 4 }], b: 1 },
    });

    expect(first).toBe(second);
    expect(first).toMatch(/^[a-f0-9]{64}$/);
  });

  it('changes when the body or path changes', () => {
    const base = computeRequestHash({
      method: 'POST',
      path: '/api/v1/treasury/payments',
      body: { amount: '10.0000' },
    });

    expect(
      computeRequestHash({
        method: 'POST',
        path: '/api/v1/treasury/payments',
        body: { amount: '11.0000' },
      }),
    ).not.toBe(base);
    expect(
      computeRequestHash({
        method: 'POST',
        path: '/api/v1/treasury/payments/other',
        body: { amount: '10.0000' },
      }),
    ).not.toBe(base);
  });
});
