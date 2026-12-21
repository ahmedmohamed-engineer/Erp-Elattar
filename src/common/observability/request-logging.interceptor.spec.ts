import { Logger, type CallHandler, type ExecutionContext } from '@nestjs/common';
import type { Request, Response } from 'express';
import { lastValueFrom, of, throwError } from 'rxjs';
import type { ActorContextService } from '../auth/actor-context.service';
import { DomainValidationException } from '../exceptions/domain-exceptions';
import { RequestLoggingInterceptor } from './request-logging.interceptor';
import { RequestContextService } from './request-context.service';

function createContext(
  request: Partial<Request>,
  response: Partial<Response> = {},
): ExecutionContext {
  return {
    switchToHttp: () => ({
      getRequest: () => request,
      getResponse: () => response,
    }),
  } as unknown as ExecutionContext;
}

function createInterceptor(): {
  interceptor: RequestLoggingInterceptor;
  actorContextService: { getActorId: jest.Mock };
} {
  const requestContextService = new RequestContextService();
  const actorContextService = { getActorId: jest.fn(() => 'actor-1') };
  const interceptor = new RequestLoggingInterceptor(
    requestContextService,
    actorContextService as unknown as ActorContextService,
  );
  return { interceptor, actorContextService };
}

describe('RequestLoggingInterceptor', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('logs concise structured request completion without headers or tokens', async () => {
    const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const { interceptor } = createInterceptor();
    const context = createContext(
      {
        method: 'GET',
        path: '/api/v1/health',
        headers: { authorization: 'Bearer top-secret', 'x-request-id': 'req-log-1' },
      },
      { statusCode: 200 },
    );
    const next = { handle: jest.fn(() => of({ ok: true })) } as unknown as CallHandler<unknown>;

    await lastValueFrom(interceptor.intercept(context, next));

    expect(log).toHaveBeenCalledTimes(1);
    const logged = log.mock.calls[0]?.[0] as string;
    expect(JSON.parse(logged)).toMatchObject({
      event: 'http_request',
      requestId: 'req-log-1',
      method: 'GET',
      path: '/api/v1/health',
      statusCode: 200,
      actorId: 'actor-1',
    });
    expect(logged).not.toContain('top-secret');
    expect(logged).not.toContain('authorization');
  });

  it('logs handler failures with redacted sensitive headers', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { interceptor } = createInterceptor();
    const context = createContext({
      method: 'GET',
      path: '/api/v1/probe',
      headers: {
        authorization: 'Bearer top-secret-token',
        cookie: 'session=secret-cookie',
        'x-request-id': 'req-log-2',
      },
    });
    const next = {
      handle: jest.fn(() => throwError(() => new DomainValidationException('boom'))),
    } as unknown as CallHandler<unknown>;

    await expect(lastValueFrom(interceptor.intercept(context, next))).rejects.toBeInstanceOf(
      DomainValidationException,
    );

    expect(warn).toHaveBeenCalledTimes(1);
    const logged = warn.mock.calls[0]?.[0] as string;
    expect(logged).not.toContain('top-secret-token');
    expect(logged).not.toContain('secret-cookie');
    expect(JSON.parse(logged)).toMatchObject({
      requestId: 'req-log-2',
      statusCode: 422,
      errorCode: 'DOMAIN_VALIDATION_ERROR',
      headers: {
        authorization: '[REDACTED]',
        cookie: '[REDACTED]',
        'x-request-id': 'req-log-2',
      },
    });
  });
});
