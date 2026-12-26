import { randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { Injectable } from '@nestjs/common';

const SCRYPT_N = 16_384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const KEY_LENGTH = 64;
const SALT_LENGTH = 16;
const MAX_PASSWORD_LENGTH = 128;
const SCRYPT_MAXMEM = 64 * 1024 * 1024;
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/;
const POSITIVE_INTEGER_PATTERN = /^[1-9][0-9]*$/;

interface ParsedHash {
  n: number;
  r: number;
  p: number;
  salt: Buffer;
  hash: Buffer;
}

function deriveKey(
  password: string,
  salt: Buffer,
  n: number,
  r: number,
  p: number,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scryptCallback(
      password,
      salt,
      KEY_LENGTH,
      { N: n, r, p, maxmem: SCRYPT_MAXMEM },
      (error, derivedKey) => {
        if (error !== null) {
          reject(error);
          return;
        }
        resolve(derivedKey);
      },
    );
  });
}

function parseScryptParameter(
  rawValue: string | undefined,
  min: number,
  max: number,
): number | null {
  if (rawValue === undefined || !POSITIVE_INTEGER_PATTERN.test(rawValue)) {
    return null;
  }
  const value = Number(rawValue);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    return null;
  }
  return value;
}

function decodeBase64Url(value: string | undefined, byteLength: number): Buffer | null {
  if (value === undefined || value.length !== Math.ceil((byteLength * 4) / 3)) {
    return null;
  }
  if (!BASE64URL_PATTERN.test(value)) {
    return null;
  }
  const decoded = Buffer.from(value, 'base64url');
  if (decoded.length !== byteLength || decoded.toString('base64url') !== value) {
    return null;
  }
  return decoded;
}

function parseHash(encoded: string): ParsedHash | null {
  const parts = encoded.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') {
    return null;
  }
  const n = parseScryptParameter(parts[1], 2, 65_536);
  const r = parseScryptParameter(parts[2], 1, 32);
  const p = parseScryptParameter(parts[3], 1, 16);
  if (
    n === null ||
    r === null ||
    p === null ||
    (n & (n - 1)) !== 0 ||
    128 * n * r + 128 * r * p > SCRYPT_MAXMEM
  ) {
    return null;
  }
  const salt = decodeBase64Url(parts[4], SALT_LENGTH);
  const hash = decodeBase64Url(parts[5], KEY_LENGTH);
  if (salt === null || hash === null) {
    return null;
  }
  return { n, r, p, salt, hash };
}

export async function hashPassword(password: string): Promise<string> {
  if (password.length === 0 || password.length > MAX_PASSWORD_LENGTH) {
    throw new Error(`Password must be between 1 and ${MAX_PASSWORD_LENGTH} characters`);
  }
  const salt = randomBytes(SALT_LENGTH);
  const hash = await deriveKey(password, salt, SCRYPT_N, SCRYPT_R, SCRYPT_P);
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString('base64url')}$${hash.toString('base64url')}`;
}

export async function verifyPassword(password: string, encodedHash: string): Promise<boolean> {
  if (password.length === 0 || password.length > MAX_PASSWORD_LENGTH) {
    return false;
  }
  const parsed = parseHash(encodedHash);
  if (parsed === null || parsed.hash.length !== KEY_LENGTH) {
    return false;
  }
  let candidate: Buffer;
  try {
    candidate = await deriveKey(password, parsed.salt, parsed.n, parsed.r, parsed.p);
  } catch {
    return false;
  }
  if (candidate.length !== parsed.hash.length) {
    return false;
  }
  return timingSafeEqual(candidate, parsed.hash);
}

@Injectable()
export class PasswordService {
  hash(password: string): Promise<string> {
    return hashPassword(password);
  }

  verify(password: string, encodedHash: string): Promise<boolean> {
    return verifyPassword(password, encodedHash);
  }
}
