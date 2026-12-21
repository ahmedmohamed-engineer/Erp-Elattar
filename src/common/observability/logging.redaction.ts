export const REDACTED_VALUE = '[REDACTED]';

const SENSITIVE_KEY_PATTERN =
  /(authorization|proxy-authorization|cookie|set-cookie|token|secret|password|api[-_]?key|signature)/i;

export function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY_PATTERN.test(key);
}

function headerValueToString(value: unknown): string {
  if (Array.isArray(value)) {
    return value.map((item) => String(item)).join(', ');
  }
  return String(value);
}

export function redactHeaders(
  headers: Record<string, unknown> | undefined,
): Record<string, string> {
  const redacted: Record<string, string> = {};
  if (headers === undefined) {
    return redacted;
  }
  for (const [key, value] of Object.entries(headers)) {
    if (value === undefined) {
      continue;
    }
    const normalizedKey = key.toLowerCase();
    redacted[normalizedKey] = isSensitiveKey(normalizedKey)
      ? REDACTED_VALUE
      : headerValueToString(value);
  }
  return redacted;
}
