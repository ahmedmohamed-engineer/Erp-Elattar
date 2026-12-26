import { PasswordService } from './password.service';

describe('PasswordService', () => {
  const service = new PasswordService();

  it('hashes with scrypt, uses a unique salt per hash, and verifies the original password', async () => {
    const password = 'correct-horse-battery-staple';
    const first = await service.hash(password);
    const second = await service.hash(password);

    expect(first).toMatch(/^scrypt\$16384\$8\$1\$[A-Za-z0-9_-]+\$[A-Za-z0-9_-]+$/);
    expect(second).not.toBe(first);
    expect(first).not.toContain(password);
    await expect(service.verify(password, first)).resolves.toBe(true);
    await expect(service.verify(password, second)).resolves.toBe(true);
  });

  it('rejects the wrong password and malformed or unsupported hash formats', async () => {
    const encoded = await service.hash('correct-password');
    await expect(service.verify('wrong-password', encoded)).resolves.toBe(false);
    await expect(service.verify('', encoded)).resolves.toBe(false);
    await expect(service.verify('correct-password', '')).resolves.toBe(false);
    await expect(service.verify('correct-password', 'plain-text')).resolves.toBe(false);
    await expect(
      service.verify('correct-password', encoded.replace('$16384$', '$1$')),
    ).resolves.toBe(false);
    await expect(service.verify('correct-password', `${encoded.slice(0, -1)}x`)).resolves.toBe(
      false,
    );
  });

  it('rejects empty passwords and passwords over the maximum length', async () => {
    await expect(service.hash('')).rejects.toThrow();
    await expect(service.hash('a'.repeat(129))).rejects.toThrow();
    const encoded = await service.hash('valid-password');
    await expect(service.verify('a'.repeat(129), encoded)).resolves.toBe(false);
  });
});
