import { createHash } from 'node:crypto';

export interface HashableRequest {
  method: string;
  path: string;
  body: unknown;
}

export function canonicalJson(value: unknown): string {
  if (value === undefined) {
    return 'null';
  }
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value) ?? 'null';
  }
  if (Array.isArray(value)) {
    return `[${value.map((entry) => canonicalJson(entry)).join(',')}]`;
  }

  const record = value as Record<string, unknown>;
  const entries = Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`);
  return `{${entries.join(',')}}`;
}

export function normalizePath(path: string): string {
  const collapsed = path.replace(/\/{2,}/g, '/');
  return collapsed.length > 1 && collapsed.endsWith('/') ? collapsed.slice(0, -1) : collapsed;
}

export function computeRequestHash(request: HashableRequest): string {
  const canonical = `${request.method.toUpperCase()} ${normalizePath(request.path)} ${canonicalJson(request.body)}`;
  return createHash('sha256').update(canonical).digest('hex');
}
