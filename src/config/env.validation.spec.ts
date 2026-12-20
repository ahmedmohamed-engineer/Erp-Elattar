import { environmentValidationSchema } from './env.validation';

const baseEnv = {
  DATABASE_HOST: 'localhost',
  DATABASE_PORT: 5432,
  DATABASE_USER: 'user',
  DATABASE_PASSWORD: 'pass',
  DATABASE_NAME: 'db',
};

describe('environmentValidationSchema', () => {
  it('requires a strong JWT secret in production', () => {
    expect(
      environmentValidationSchema.validate({
        ...baseEnv,
        NODE_ENV: 'production',
      }).error,
    ).toBeDefined();

    expect(
      environmentValidationSchema.validate({
        ...baseEnv,
        NODE_ENV: 'production',
        JWT_SECRET: 'too-short',
      }).error,
    ).toBeDefined();

    expect(
      environmentValidationSchema.validate({
        ...baseEnv,
        NODE_ENV: 'production',
        JWT_SECRET: 'a-production-grade-secret-with-32-byte-minimum',
      }).error,
    ).toBeUndefined();
  });

  it('keeps JWT_SECRET optional outside production', () => {
    expect(
      environmentValidationSchema.validate({
        ...baseEnv,
        NODE_ENV: 'test',
      }).error,
    ).toBeUndefined();
  });

  it('defaults and validates JWT issuer and audience settings', () => {
    const defaults = environmentValidationSchema.validate({
      ...baseEnv,
      NODE_ENV: 'test',
    });
    expect(defaults.error).toBeUndefined();
    expect(defaults.value).toMatchObject({
      JWT_ISSUER: 'atara-erp',
      JWT_AUDIENCE: 'atara-erp-api',
    });

    expect(
      environmentValidationSchema.validate({
        ...baseEnv,
        NODE_ENV: 'test',
        JWT_ISSUER: 'custom-issuer',
        JWT_AUDIENCE: 'custom-audience',
      }).error,
    ).toBeUndefined();

    expect(
      environmentValidationSchema.validate({
        ...baseEnv,
        NODE_ENV: 'test',
        JWT_ISSUER: '',
      }).error,
    ).toBeDefined();
  });
});
