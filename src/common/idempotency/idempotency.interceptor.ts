import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  type CallHandler,
  type ExecutionContext,
  type NestInterceptor,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { lastValueFrom, of, type Observable } from 'rxjs';
import {
  TRANSACTION_RUNNER,
  type TransactionContext,
  type TransactionRunner,
} from '../transactions/transaction-runner';
import { IDEMPOTENCY_KEY_HEADER } from './idempotency.constants';
import { IdempotencyService } from './idempotency.service';
import { IDEMPOTENT_METADATA_KEY } from './idempotent.decorator';
import { computeRequestHash } from './request-hash';

/**
 * HTTP idempotency for routes marked with `@Idempotent()`.
 *
 * The claim, handler mutation, completion, and replay lookup all run in one
 * `TransactionRunner` unit of work. Nested service transactions reuse this
 * active transaction, so the claim and the posting commit or roll back
 * together; a failed handler leaves no persisted key and can be retried with
 * the same key once the failure is corrected.
 */
@Injectable()
export class IdempotencyInterceptor implements NestInterceptor<unknown, unknown> {
  constructor(
    @Inject(TRANSACTION_RUNNER) private readonly transactionRunner: TransactionRunner,
    private readonly idempotencyService: IdempotencyService,
    private readonly reflector: Reflector,
  ) {}

  async intercept(
    context: ExecutionContext,
    next: CallHandler<unknown>,
  ): Promise<Observable<unknown>> {
    const idempotent = this.reflector.getAllAndOverride<boolean>(IDEMPOTENT_METADATA_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (idempotent !== true) {
      return next.handle();
    }

    const request = context.switchToHttp().getRequest<Request>();
    const rawKey = request.headers[IDEMPOTENCY_KEY_HEADER];
    const idempotencyKey = Array.isArray(rawKey) ? rawKey[0] : rawKey;
    if (typeof idempotencyKey !== 'string' || idempotencyKey.trim() === '') {
      throw new BadRequestException(`${IDEMPOTENCY_KEY_HEADER} header is required`);
    }

    const scope = `${context.getClass().name}.${context.getHandler().name}`;
    const requestHash = computeRequestHash({
      method: request.method,
      path: request.path,
      body: request.body,
    });

    const result = await this.transactionRunner.run(async (tx: TransactionContext) => {
      const claim = await this.idempotencyService.claim(
        scope,
        idempotencyKey.trim(),
        requestHash,
        tx.client,
      );

      if (!claim.claimed) {
        if (claim.status === 'COMPLETED') {
          return claim.responseBody;
        }
        throw new ConflictException(
          claim.status === 'IN_PROGRESS'
            ? 'A request with this idempotency key is already in progress'
            : 'A previous request with this idempotency key failed; retry with a new key',
        );
      }

      const body = await lastValueFrom(next.handle());
      await this.idempotencyService.complete(claim.id, { responseBody: body }, tx.client);
      return body;
    });

    return of(result);
  }
}
