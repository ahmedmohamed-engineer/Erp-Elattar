import {
  HttpException,
  Injectable,
  Logger,
  type CallHandler,
  type ExecutionContext,
  type NestInterceptor,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { tap, type Observable } from 'rxjs';
import { ActorContextService } from '../auth/actor-context.service';
import { DomainException } from '../exceptions/domain.exception';
import { httpStatusForDomainException } from '../http/domain-exception.filter';
import { redactHeaders } from './logging.redaction';
import {
  getRequestContext,
  REQUEST_ID_HEADER,
  requestPath,
  resolveRequestId,
} from './request-context';
import { RequestContextService } from './request-context.service';

interface RequestLogEntry {
  event: 'http_request';
  requestId: string;
  method: string;
  path: string;
  statusCode: number;
  durationMs: number;
  actorId: string | null;
  errorCode?: string;
  headers?: Record<string, string>;
}

function statusForError(error: unknown): number {
  if (error instanceof DomainException) {
    return httpStatusForDomainException(error);
  }
  if (error instanceof HttpException) {
    return error.getStatus();
  }
  return 500;
}

function errorCodeFor(error: unknown, statusCode: number): string {
  if (error instanceof DomainException) {
    return error.code;
  }
  if (error instanceof HttpException) {
    return error.name;
  }
  return statusCode >= 500 ? 'INTERNAL_ERROR' : 'HTTP_ERROR';
}

@Injectable()
export class RequestLoggingInterceptor implements NestInterceptor<unknown, unknown> {
  private readonly logger = new Logger('HTTP');

  constructor(
    private readonly requestContextService: RequestContextService,
    private readonly actorContextService: ActorContextService,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler<unknown>): Observable<unknown> {
    const http = context.switchToHttp();
    const request = http.getRequest<Request>();
    const response = http.getResponse<Response>();
    const contextValue = this.requestContextService.get();
    const requestId =
      contextValue?.requestId ??
      getRequestContext(request)?.requestId ??
      resolveRequestId(request.headers[REQUEST_ID_HEADER]);
    const startedAt = contextValue?.startedAt ?? performance.now();
    const method = request.method;
    const path = requestPath(request);

    return next.handle().pipe(
      tap({
        next: () => {
          this.writeLog({
            event: 'http_request',
            requestId,
            method,
            path,
            statusCode: response.statusCode,
            durationMs: Math.max(0, Math.round(performance.now() - startedAt)),
            actorId: this.actorContextService.getActorId() ?? null,
          });
        },
        error: (error: unknown) => {
          const statusCode = statusForError(error);
          this.writeLog({
            event: 'http_request',
            requestId,
            method,
            path,
            statusCode,
            durationMs: Math.max(0, Math.round(performance.now() - startedAt)),
            actorId: this.actorContextService.getActorId() ?? null,
            errorCode: errorCodeFor(error, statusCode),
            headers: redactHeaders(request.headers),
          });
        },
      }),
    );
  }

  private writeLog(entry: RequestLogEntry): void {
    const serialized = JSON.stringify(entry);
    if (entry.statusCode >= 500) {
      this.logger.error(serialized);
    } else if (entry.statusCode >= 400) {
      this.logger.warn(serialized);
    } else {
      this.logger.log(serialized);
    }
  }
}
