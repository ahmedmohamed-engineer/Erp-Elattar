import Joi from 'joi';

export const environmentValidationSchema = Joi.object({
  NODE_ENV: Joi.string().valid('development', 'test', 'production').default('development'),
  PORT: Joi.number().port().default(3000),
  API_PREFIX: Joi.string().default('api/v1'),

  DATABASE_HOST: Joi.string().required(),
  DATABASE_PORT: Joi.number().port().required(),
  DATABASE_USER: Joi.string().required(),
  DATABASE_PASSWORD: Joi.string().required(),
  DATABASE_NAME: Joi.string().required(),
  DATABASE_POOL_MAX: Joi.number().integer().min(1).default(10),
  DATABASE_SSL: Joi.boolean().default(false),

  DEFAULT_CURRENCY: Joi.string().length(3).uppercase().default('EGP'),
  DECIMAL_PRECISION: Joi.number().integer().min(10).max(38).default(18),
  DECIMAL_SCALE: Joi.number().integer().min(0).max(18).default(6),

  JWT_SECRET: Joi.when('NODE_ENV', {
    is: 'production',
    then: Joi.string().min(32).required(),
    otherwise: Joi.string().min(1).optional(),
  }),
  JWT_ISSUER: Joi.string().trim().min(1).default('atara-erp'),
  JWT_AUDIENCE: Joi.string().trim().min(1).default('atara-erp-api'),
  JWT_TTL_SECONDS: Joi.number().integer().min(60).max(604800).default(28800),
}).unknown(true);
