import type { Request, Response } from 'express';
import { REQUEST_ID_HEADER, resolveRequestId, type RequestWithContext } from './request-context';
import { RequestContextMiddleware } from './request-context.middleware';
import { RequestContextService } from './request-context.service';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function tick(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

describe('request correlation', () => {
  it('accepts safe caller request IDs and generates valid UUIDs otherwise', () => {
    expect(resolveRequestId('req-123_ABC:9')).toBe('req-123_ABC:9');
    expect(resolveRequestId('  req-trimmed  ')).toBe('req-trimmed');

    for (const invalid of [
      undefined,
      '',
      '   ',
      'bad id',
      'bad\nid',
      '-starts-with-punctuation',
      'x'.repeat(129),
    ]) {
      expect(resolveRequestId(invalid)).toMatch(UUID_PATTERN);
    }
  });

  it('propagates request context through asynchronous work and isolates runs', async () => {
    const service = new RequestContextService();
    expect(service.get()).toBeUndefined();

    const results = await Promise.all([
      service.run({ requestId: 'req-1', method: 'GET', path: '/one', startedAt: 1 }, async () => {
        await tick();
        return service.getRequestId();
      }),
      service.run({ requestId: 'req-2', method: 'GET', path: '/two', startedAt: 2 }, async () => {
        await tick();
        return service.getRequestId();
      }),
    ]);

    expect(results).toEqual(['req-1', 'req-2']);
    expect(service.get()).toBeUndefined();
  });

  it('sets request context, echoes or generates the response header, and calls next', () => {
    const service = new RequestContextService();
    const middleware = new RequestContextMiddleware(service);
    const request = {
      headers: { [REQUEST_ID_HEADER]: 'caller-id-1' },
      method: 'GET',
      path: '/api/v1/health',
    } as unknown as Request;
    const setHeader = jest.fn();
    const response = { setHeader } as unknown as Response;
    const next = jest.fn(() => {
      expect(service.get()).toMatchObject({
        requestId: 'caller-id-1',
        method: 'GET',
        path: '/api/v1/health',
      });
    });

    middleware.use(request, response, next);

    expect(setHeader).toHaveBeenCalledWith(REQUEST_ID_HEADER, 'caller-id-1');
    expect((request as RequestWithContext).requestContext?.requestId).toBe('caller-id-1');
    expect(next).toHaveBeenCalledTimes(1);
    expect(service.get()).toBeUndefined();
  });

  it('replaces an invalid incoming header with a generated request ID', () => {
    const service = new RequestContextService();
    const middleware = new RequestContextMiddleware(service);
    const request = {
      headers: { [REQUEST_ID_HEADER]: 'invalid id with spaces' },
      method: 'GET',
      path: '/',
    } as unknown as Request;
    const response = { setHeader: jest.fn() } as unknown as Response;

    middleware.use(request, response, jest.fn());

    const headerCall = (response.setHeader as jest.Mock).mock.calls[0] as
      [string, string] | undefined;
    expect(headerCall?.[0]).toBe(REQUEST_ID_HEADER);
    expect(headerCall?.[1]).toMatch(UUID_PATTERN);
  });
});
