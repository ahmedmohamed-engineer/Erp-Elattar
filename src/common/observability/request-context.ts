import { randomUUID } from 'node:crypto';
import type { Request } from 'express';

export const REQUEST_ID_HEADER = 'x-request-id';

const REQUEST_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

export interface RequestContext {
  requestId: string;
  method: string;
  path: string;
  startedAt: number;
}

export type RequestWithContext = Request & { requestContext?: RequestContext };

export function resolveRequestId(value: string | string[] | undefined): string {
  const raw = Array.isArray(value) ? value[0] : value;
  if (raw === undefined) {
    return randomUUID();
  }
  const trimmed = raw.trim();
  return REQUEST_ID_PATTERN.test(trimmed) ? trimmed : randomUUID();
}

export function getRequestContext(request: Request | undefined): RequestContext | undefined {
  return (request as RequestWithContext | undefined)?.requestContext;
}

export function requestPath(request: Request): string {
  if (typeof request.path === 'string' && request.path !== '') {
    return request.path;
  }
  const url = request.originalUrl ?? request.url ?? '/';
  return url.split('?')[0] ?? '/';
}
