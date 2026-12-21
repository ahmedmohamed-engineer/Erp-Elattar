import { Injectable, type NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import {
  REQUEST_ID_HEADER,
  requestPath,
  resolveRequestId,
  type RequestContext,
  type RequestWithContext,
} from './request-context';
import { RequestContextService } from './request-context.service';

@Injectable()
export class RequestContextMiddleware implements NestMiddleware {
  constructor(private readonly requestContextService: RequestContextService) {}

  use(request: Request, response: Response, next: NextFunction): void {
    const requestId = resolveRequestId(request.headers[REQUEST_ID_HEADER]);
    const context: RequestContext = {
      requestId,
      method: request.method,
      path: requestPath(request),
      startedAt: performance.now(),
    };

    (request as RequestWithContext).requestContext = context;
    response.setHeader(REQUEST_ID_HEADER, requestId);
    this.requestContextService.run(context, () => next());
  }
}
