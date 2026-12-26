import { PasswordService } from './password.service';

const PASSWORD = 'correct-password';
const BASE64URL_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

function getPart(encoded: string, index: number): string {
  return encoded.split('$')[index] ?? '';
}

function setPart(encoded: string, index: number, value: string): string {
  return encoded
    .split('$')
    .map((part, partIndex) => (partIndex === index ? value : part))
    .join('$');
}

function nonCanonicalBase64Url(value: string): string {
  const lastCharacter = value.at(-1) ?? '';
  const alphabetIndex = BASE64URL_ALPHABET.indexOf(lastCharacter);
  if (alphabetIndex < 0) {
    throw new Error('Value is not base64url');
  }
  const replacement = BASE64URL_ALPHABET[(alphabetIndex & 0b110000) | 1] ?? '';
  return `${value.slice(0, -1)}${replacement}`;
}

type HashMutation = (encoded: string) => string;

const MALFORMED_OR_UNSUPPORTED: ReadonlyArray<readonly [string, HashMutation]> = [
  ['empty string', () => ''],
  ['plain text', () => PASSWORD],
  ['missing fields', (encoded) => encoded.split('$').slice(0, 5).join('$')],
  ['extra fields', (encoded) => `${encoded}$extra`],
  ['wrong algorithm prefix', (encoded) => setPart(encoded, 0, 'bcrypt')],
  ['unsupported argon2 hash', () => '$argon2id$v=19$m=65536,t=3,p=4$c2FsdA$aGFzaA'],
  ['empty parameter', (encoded) => setPart(encoded, 1, '')],
  ['non-numeric parameter', (encoded) => setPart(encoded, 1, '16384x')],
  ['decimal parameter', (encoded) => setPart(encoded, 1, '16384.0')],
  ['exponent parameter', (encoded) => setPart(encoded, 1, '1e4')],
  ['whitespace parameter', (encoded) => setPart(encoded, 1, ' 16384')],
  ['leading-zero parameter', (encoded) => setPart(encoded, 1, '016384')],
  ['negative parameter', (encoded) => setPart(encoded, 1, '-16384')],
  ['non-power-of-two N', (encoded) => setPart(encoded, 1, '3')],
  ['N too small', (encoded) => setPart(encoded, 1, '1')],
  ['N too large', (encoded) => setPart(encoded, 1, '131072')],
  ['r out of range', (encoded) => setPart(encoded, 2, '0')],
  ['p out of range', (encoded) => setPart(encoded, 3, '17')],
  ['excessive scrypt memory', (encoded) => setPart(encoded, 1, '65536')],
  ['padded salt', (encoded) => setPart(encoded, 4, `${getPart(encoded, 4)}=`)],
  [
    'invalid salt characters',
    (encoded) => setPart(encoded, 4, `${getPart(encoded, 4).slice(0, -1)}!`),
  ],
  ['padded hash', (encoded) => setPart(encoded, 5, `${getPart(encoded, 5)}=`)],
  [
    'invalid hash characters',
    (encoded) => setPart(encoded, 5, `${getPart(encoded, 5).slice(0, -1)}+`),
  ],
];

describe('PasswordService', () => {
  const service = new PasswordService();
  let encoded: string;

  beforeAll(async () => {
    encoded = await service.hash(PASSWORD);
  });

  it('hashes with scrypt, uses a unique salt per hash, and verifies the original password', async () => {
    const first = await service.hash(PASSWORD);
    const second = await service.hash(PASSWORD);

    expect(first).toMatch(/^scrypt\$16384\$8\$1\$[A-Za-z0-9_-]+\$[A-Za-z0-9_-]+$/);
    expect(second).not.toBe(first);
    expect(first).not.toContain(PASSWORD);
    await expect(service.verify(PASSWORD, first)).resolves.toBe(true);
    await expect(service.verify(PASSWORD, second)).resolves.toBe(true);
    await expect(service.verify(PASSWORD, encoded)).resolves.toBe(true);
  });

  it('rejects the wrong password and invalid password lengths', async () => {
    await expect(service.verify('wrong-password', encoded)).resolves.toBe(false);
    await expect(service.verify('', encoded)).resolves.toBe(false);
    await expect(service.verify('a'.repeat(129), encoded)).resolves.toBe(false);
    await expect(service.hash('')).rejects.toThrow('Password must be between 1 and 128 characters');
    await expect(service.hash('a'.repeat(129))).rejects.toThrow(
      'Password must be between 1 and 128 characters',
    );
  });

  it.each(MALFORMED_OR_UNSUPPORTED)(
    'rejects malformed or unsupported hash: %s',
    async (_caseName, mutate) => {
      await expect(service.verify(PASSWORD, mutate(encoded))).resolves.toBe(false);
    },
  );

  it('rejects truncated salt and digest encodings', async () => {
    const salt = getPart(encoded, 4);
    const digest = Buffer.from(getPart(encoded, 5), 'base64url');

    await expect(
      service.verify(PASSWORD, setPart(encoded, 5, getPart(encoded, 5).slice(0, -1))),
    ).resolves.toBe(false);
    await expect(
      service.verify(PASSWORD, setPart(encoded, 5, digest.subarray(0, 32).toString('base64url'))),
    ).resolves.toBe(false);
    await expect(
      service.verify(
        PASSWORD,
        setPart(encoded, 4, Buffer.from(salt, 'base64url').subarray(0, 8).toString('base64url')),
      ),
    ).resolves.toBe(false);
  });

  it('rejects tampered digest and salt bytes with matching lengths', async () => {
    const salt = Buffer.from(getPart(encoded, 4), 'base64url');
    const digest = Buffer.from(getPart(encoded, 5), 'base64url');
    const tamperedSalt = Buffer.from(salt);
    const tamperedDigest = Buffer.from(digest);
    tamperedSalt[0] = (tamperedSalt[0] ?? 0) ^ 1;
    tamperedDigest[0] = (tamperedDigest[0] ?? 0) ^ 1;

    await expect(
      service.verify(PASSWORD, setPart(encoded, 4, tamperedSalt.toString('base64url'))),
    ).resolves.toBe(false);
    await expect(
      service.verify(PASSWORD, setPart(encoded, 5, tamperedDigest.toString('base64url'))),
    ).resolves.toBe(false);
  });

  it('rejects non-canonical base64url with unused trailing bits', async () => {
    const salt = getPart(encoded, 4);
    const digest = getPart(encoded, 5);
    const nonCanonicalSalt = nonCanonicalBase64Url(salt);
    const nonCanonicalDigest = nonCanonicalBase64Url(digest);

    expect(Buffer.from(nonCanonicalSalt, 'base64url').equals(Buffer.from(salt, 'base64url'))).toBe(
      true,
    );
    expect(
      Buffer.from(nonCanonicalDigest, 'base64url').equals(Buffer.from(digest, 'base64url')),
    ).toBe(true);
    await expect(service.verify(PASSWORD, setPart(encoded, 4, nonCanonicalSalt))).resolves.toBe(
      false,
    );
    await expect(service.verify(PASSWORD, setPart(encoded, 5, nonCanonicalDigest))).resolves.toBe(
      false,
    );
  });
});
