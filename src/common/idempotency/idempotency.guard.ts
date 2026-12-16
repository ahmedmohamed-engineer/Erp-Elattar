import { Injectable, CanActivate, ExecutionContext, BadRequestException } from '@nestjs/common';
import type { Request } from 'express';
import { IDEMPOTENCY_KEY_HEADER } from './idempotency.constants';

@Injectable()
export class IdempotencyGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();
    const idempotencyKey = request.headers[IDEMPOTENCY_KEY_HEADER];

    if (!idempotencyKey) {
      throw new BadRequestException(`Missing ${IDEMPOTENCY_KEY_HEADER} header`);
    }

    return true;
  }
}
