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
import { catchError, concatMap, from, map, mergeMap, of, throwError, type Observable } from 'rxjs';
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
 * Claim, completion, and failure rows are persisted through
 * `IdempotencyService` on short `TransactionRunner` transactions that surround
 * the handler's own business transaction: the claim is committed before the
 * handler runs so concurrent duplicates cannot execute, the handler's
 * transaction stays fully atomic (its rollback is untouched), and a failed
 * handler is recorded as `FAILED` without caching any success response.
 * Ledger unique constraints remain the database-level backstop.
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

    const claim = await this.transactionRunner.run((tx: TransactionContext) =>
      this.idempotencyService.claim(scope, idempotencyKey.trim(), requestHash, tx.client),
    );

    if (!claim.claimed) {
      if (claim.status === 'COMPLETED') {
        return of(claim.responseBody);
      }
      throw new ConflictException(
        claim.status === 'IN_PROGRESS'
          ? 'A request with this idempotency key is already in progress'
          : 'A previous request with this idempotency key failed; retry with a new key',
      );
    }

    return next.handle().pipe(
      concatMap((body: unknown) =>
        from(
          this.transactionRunner.run((tx: TransactionContext) =>
            this.idempotencyService.complete(claim.id, { responseBody: body }, tx.client),
          ),
        ).pipe(map(() => body)),
      ),
      catchError((error: unknown) =>
        from(
          this.transactionRunner.run((tx: TransactionContext) =>
            this.idempotencyService.fail(claim.id, tx.client),
          ),
        ).pipe(mergeMap(() => throwError(() => error))),
      ),
    );
  }
}
