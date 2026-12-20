import type { PoolClient } from 'pg';
import { DuplicateResourceException } from '../exceptions/domain-exceptions';
import { IN_PROGRESS_LEASE_MS, IdempotencyService } from './idempotency.service';

function createClient(): { client: PoolClient; query: jest.Mock } {
  const query = jest.fn();
  return { client: { query } as unknown as PoolClient, query };
}

describe('IdempotencyService', () => {
  const service = new IdempotencyService();
  const scope = 'treasury.payments.post';
  const key = 'key-1';
  const requestHash = 'hash-1';

  it('claims a fresh key inside the caller transaction', async () => {
    const { client, query } = createClient();
    query.mockResolvedValueOnce({
      rows: [
        {
          id: 'idem-1',
          status: 'IN_PROGRESS',
          request_hash: requestHash,
          resource_type: null,
          resource_id: null,
          response_body: null,
          created_at: new Date(),
        },
      ],
    });

    const claim = await service.claim(scope, key, requestHash, client);

    expect(query).toHaveBeenCalledTimes(1);
    expect(claim).toEqual({
      id: 'idem-1',
      status: 'IN_PROGRESS',
      claimed: true,
      resourceType: null,
      resourceId: null,
      responseBody: null,
    });
  });

  it('returns the stored result for a duplicate key', async () => {
    const { client, query } = createClient();
    query.mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({
      rows: [
        {
          id: 'idem-1',
          status: 'COMPLETED',
          request_hash: requestHash,
          resource_type: 'payment',
          resource_id: 'payment-1',
          response_body: { paymentId: 'payment-1' },
          created_at: new Date(),
        },
      ],
    });

    const claim = await service.claim(scope, key, requestHash, client);

    expect(claim).toEqual({
      id: 'idem-1',
      status: 'COMPLETED',
      claimed: false,
      resourceType: 'payment',
      resourceId: 'payment-1',
      responseBody: { paymentId: 'payment-1' },
    });
  });

  it('rejects the same key with a different request hash', async () => {
    const { client, query } = createClient();
    query.mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({
      rows: [
        {
          id: 'idem-1',
          status: 'COMPLETED',
          request_hash: 'other-hash',
          resource_type: null,
          resource_id: null,
          response_body: null,
          created_at: new Date(),
        },
      ],
    });

    await expect(service.claim(scope, key, requestHash, client)).rejects.toBeInstanceOf(
      DuplicateResourceException,
    );
  });

  it('keeps a fresh IN_PROGRESS claim locked', async () => {
    const { client, query } = createClient();
    query.mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({
      rows: [
        {
          id: 'idem-1',
          status: 'IN_PROGRESS',
          request_hash: requestHash,
          resource_type: null,
          resource_id: null,
          response_body: null,
          created_at: new Date(),
        },
      ],
    });

    const claim = await service.claim(scope, key, requestHash, client);

    expect(claim.claimed).toBe(false);
    expect(claim.status).toBe('IN_PROGRESS');
    expect(query).toHaveBeenCalledTimes(2);
  });

  it('reclaims an expired IN_PROGRESS lease atomically', async () => {
    const { client, query } = createClient();
    const stale = new Date(Date.now() - IN_PROGRESS_LEASE_MS - 1000);
    query
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({
        rows: [
          {
            id: 'idem-1',
            status: 'IN_PROGRESS',
            request_hash: requestHash,
            resource_type: null,
            resource_id: null,
            response_body: null,
            created_at: stale,
          },
        ],
      })
      .mockResolvedValueOnce({
        rows: [
          {
            id: 'idem-1',
            status: 'IN_PROGRESS',
            request_hash: requestHash,
            resource_type: null,
            resource_id: null,
            response_body: null,
            created_at: new Date(),
          },
        ],
      });

    const claim = await service.claim(scope, key, requestHash, client);

    expect(claim.claimed).toBe(true);
    expect(claim.status).toBe('IN_PROGRESS');
    expect(query).toHaveBeenCalledTimes(3);
    expect(query).toHaveBeenNthCalledWith(
      3,
      expect.stringContaining("SET status = 'IN_PROGRESS'"),
      [expect.any(String)],
    );
  });

  it('allows a legacy FAILED key with the same request hash to be retried', async () => {
    const { client, query } = createClient();
    query
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({
        rows: [
          {
            id: 'idem-1',
            status: 'FAILED',
            request_hash: requestHash,
            resource_type: null,
            resource_id: null,
            response_body: null,
            created_at: new Date(),
          },
        ],
      })
      .mockResolvedValueOnce({
        rows: [
          {
            id: 'idem-1',
            status: 'IN_PROGRESS',
            request_hash: requestHash,
            resource_type: null,
            resource_id: null,
            response_body: null,
            created_at: new Date(),
          },
        ],
      });

    const claim = await service.claim(scope, key, requestHash, client);

    expect(claim.claimed).toBe(true);
    expect(query).toHaveBeenCalledTimes(3);
  });

  it('completes a claim with the result payload', async () => {
    const { client, query } = createClient();
    query.mockResolvedValueOnce({ rows: [] });

    await service.complete('idem-1', { resourceType: 'payment', resourceId: 'payment-1' }, client);

    expect(query).toHaveBeenCalledWith(expect.stringContaining("status = 'COMPLETED'"), [
      'idem-1',
      'payment',
      'payment-1',
      null,
    ]);
  });

  it('marks a claim as failed', async () => {
    const { client, query } = createClient();
    query.mockResolvedValueOnce({ rows: [] });

    await service.fail('idem-1', client);

    expect(query).toHaveBeenCalledWith(expect.stringContaining("status = 'FAILED'"), ['idem-1']);
  });
});
