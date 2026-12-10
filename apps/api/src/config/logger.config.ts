import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Params } from 'nestjs-pino';

import { IGNORED_TELEMETRY_PATH } from './app.config';

export const LOG_LEVELS = [
  'fatal',
  'error',
  'warn',
  'info',
  'debug',
  'trace',
] as const;

export type LogLevel = (typeof LOG_LEVELS)[number];

/** Заголовки с секретами: в логи не попадают ни при каких обстоятельствах. */
export const REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["set-cookie"]',
  'req.headers["x-internal-secret"]',
  'res.headers["set-cookie"]',
  'res.headers.authorization',
  'headers.authorization',
  'headers.cookie',
  'headers["set-cookie"]',
  'headers["x-internal-secret"]',
];

type RoutedRequest = IncomingMessage & {
  id?: string | number;
  route?: { path?: string };
  baseUrl?: string;
  originalUrl?: string;
};

const stripQuery = (url = '') => url.split(/[?#]/, 1)[0];

/**
 * Маршрут вместо сырого URL: `/api/todos/:id`, без query и без значений параметров.
 * Если роут не определился (404, ошибка до роутера), берём путь без query.
 */
export const getRoute = (req: RoutedRequest): string => {
  const routePath = req.route?.path;

  if (typeof routePath === 'string') {
    return `${req.baseUrl ?? ''}${routePath}`;
  }

  return stripQuery(req.originalUrl ?? req.url);
};

/** Что пишем про запрос: без заголовков, query, тела и IP клиента. */
export const serializeRequest = (req: RoutedRequest) => ({
  id: req.id,
  method: req.method,
  route: getRoute(req),
});

export const serializeResponse = (res: ServerResponse) => ({
  statusCode: res.statusCode,
});

const resolveLevel = (env: NodeJS.ProcessEnv): string => {
  const level = env.LOG_LEVEL?.trim().toLowerCase();

  if (level) {
    return level;
  }

  // В тестах по умолчанию тихо; явный LOG_LEVEL это перекрывает
  return env.NODE_ENV === 'test' ? 'silent' : 'info';
};

const canUsePretty = (): boolean => {
  try {
    require.resolve('pino-pretty');
    return true;
  } catch {
    // pino-pretty только в devDependencies: в prod-образе его нет
    return false;
  }
};

/**
 * Параметры nestjs-pino: JSON в stdout (его собирает Alloy), читаемый вывод только
 * при `NODE_ENV=development`. Уровни числовые (50 = error, 40 = warn): на них
 * рассчитаны запросы дашборда. `trace_id`/`span_id` добавляет инструментация pino.
 */
export const buildLoggerParams = (
  env: NodeJS.ProcessEnv = process.env,
): Params => ({
  pinoHttp: {
    level: resolveLevel(env),
    redact: { paths: REDACT_PATHS, censor: '[Redacted]' },
    genReqId: () => randomUUID(),
    serializers: {
      req: serializeRequest,
      res: serializeResponse,
    },
    customLogLevel: (_req, res, error) => {
      if (error || res.statusCode >= 500) {
        return 'error';
      }

      return res.statusCode >= 400 ? 'warn' : 'info';
    },
    autoLogging: {
      ignore: (req) => IGNORED_TELEMETRY_PATH.test(req.url ?? ''),
    },
    ...(env.NODE_ENV === 'development' && canUsePretty()
      ? {
          transport: {
            target: 'pino-pretty',
            options: { singleLine: true, colorize: true },
          },
        }
      : {}),
  },
});
