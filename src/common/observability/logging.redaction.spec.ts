import { isSensitiveKey, REDACTED_VALUE, redactHeaders } from './logging.redaction';

describe('logging redaction', () => {
  it('redacts sensitive headers and tokens while preserving safe correlation fields', () => {
    const result = redactHeaders({
      Authorization: 'Bearer super-secret-token',
      Cookie: 'session=abc123',
      'Set-Cookie': ['session=abc123; HttpOnly'],
      'x-api-key': 'key-123',
      'X-Auth-Token': 'token-456',
      'x-request-id': 'req-1',
      'content-type': 'application/json',
      'x-empty': undefined,
    });

    expect(result).toEqual({
      authorization: REDACTED_VALUE,
      cookie: REDACTED_VALUE,
      'set-cookie': REDACTED_VALUE,
      'x-api-key': REDACTED_VALUE,
      'x-auth-token': REDACTED_VALUE,
      'x-request-id': 'req-1',
      'content-type': 'application/json',
    });
    expect(JSON.stringify(result)).not.toContain('super-secret-token');
    expect(JSON.stringify(result)).not.toContain('abc123');
  });

  it('handles missing headers and recognizes sensitive key names', () => {
    expect(redactHeaders(undefined)).toEqual({});
    expect(isSensitiveKey('x-password')).toBe(true);
    expect(isSensitiveKey('proxy-authorization')).toBe(true);
    expect(isSensitiveKey('signature')).toBe(true);
    expect(isSensitiveKey('user-agent')).toBe(false);
  });
});
