import * as Joi from 'joi';

/**
 * Проверка окружения при старте: без обязательных переменных приложение
 * не поднимается и пишет, чего именно не хватает.
 */
export const validationSchema = Joi.object({
  NODE_ENV: Joi.string()
    .valid('development', 'test', 'production')
    .default('development'),

  SERVER_PORT: Joi.number().port().required(),

  PORT: Joi.number().port().optional(),

  CLIENT_URL: Joi.string().uri().required(),

  DATABASE_URL: Joi.string().required(),

  REDIS_URL: Joi.string().required(),

  REDIS_PORT: Joi.number().port().default(6379),

  JWT_SECRET: Joi.string().min(32).required(),

  // Секрет сессий Auth.js: AuthGuard читает AUTH_SECRET или NEXTAUTH_SECRET.
  AUTH_SECRET: Joi.string().min(16),
  NEXTAUTH_SECRET: Joi.string().min(16),

  // Почта: провайдер и отправитель. В production без EMAIL_FROM письма уйти не могут.
  EMAIL_PROVIDER: Joi.string()
    .valid('sendgrid', 'resend')
    .empty('')
    .default('sendgrid'),
  EMAIL_FROM: Joi.string().empty('').when('NODE_ENV', {
    is: 'production',
    then: Joi.required(),
    otherwise: Joi.optional(),
  }),
  // Секрет токенов подтверждения почты; без него берётся производный от JWT_SECRET.
  EMAIL_VERIFICATION_SECRET: Joi.string().empty('').min(32).optional(),
  SENDGRID_API_KEY: Joi.string().empty('').optional(),
  RESEND_API_KEY: Joi.string().empty('').optional(),

  // Общий секрет web -> api (заголовок X-Internal-Secret на validate и SSR).
  // Обязателен в production; вне production без него validate открыт (локальная
  // разработка и тесты без web), а X-Client-IP не принимается.
  INTERNAL_API_SECRET: Joi.string().empty('').min(32).when('NODE_ENV', {
    is: 'production',
    then: Joi.required(),
    otherwise: Joi.optional(),
  }),

  RABBITMQ_URL: Joi.string().required(),

  // SMS: dev-мок с кодом 123456 только вне production; суточный потолок отправок.
  SMS_DEV_MOCK: Joi.boolean().when('NODE_ENV', {
    is: 'production',
    then: Joi.valid(false),
    otherwise: Joi.optional(),
  }),
  SMS_DAILY_LIMIT: Joi.number().integer().min(1).default(1000),

  // reCAPTCHA v3: минимальный score и разрешённые hostname (через запятую).
  // Пусто = хост из CLIENT_URL (сайт web, где получен токен).
  CAPTCHA_MIN_SCORE: Joi.number().min(0).max(1).default(0.5),
  CAPTCHA_ALLOWED_HOSTNAMES: Joi.string().empty('').optional(),
  // reCAPTCHA: адрес siteverify подменяется только для Playwright в CI (заглушка), в production запрещён.
  GOOGLE_CAPTCHA_VERIFY_URL: Joi.string()
    .uri({ scheme: ['http', 'https'] })
    .empty('')
    .when('NODE_ENV', {
      is: 'production',
      then: Joi.forbidden(),
      otherwise: Joi.optional(),
    }),

  // Уровень логов (pino). Пусто = info (в тестах silent).
  LOG_LEVEL: Joi.string()
    .valid('fatal', 'error', 'warn', 'info', 'debug', 'trace')
    .empty('')
    .optional(),

  // Sentry (docs/sentry.md): пустой SENTRY_DSN выключает его. GRAFANA_URL нужен для ссылок из события на трейс.
  SENTRY_DSN: Joi.string().uri().empty('').optional(),
  SENTRY_ENVIRONMENT: Joi.string().empty('').optional(),
  SENTRY_RELEASE: Joi.string().empty('').optional(),
  GRAFANA_URL: Joi.string().uri().empty('').optional(),

  ENABLE_SWAGGER: Joi.boolean().optional(),
  ENABLE_METRICS: Joi.boolean().optional(),
  TRUST_PROXY: Joi.string().optional(),
})
  .or('AUTH_SECRET', 'NEXTAUTH_SECRET')
  .unknown(true);
