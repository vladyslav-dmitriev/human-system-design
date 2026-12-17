/**
 * OpenTelemetry для API. Импортируется ПЕРВОЙ строкой в main.ts: инструментации
 * патчат http, express, pg, ioredis, amqplib и pino при загрузке модулей, поэтому
 * SDK должен стартовать до загрузки этих модулей.
 *
 * Сам API собран в CommonJS, и его зависимости патчатся require-хуками. Но ядро Nest 12
 * распространяется только как ESM: @nestjs/core грузится через require(esm), а express
 * импортирует ESM-модуль @nestjs/platform-express. Такие загрузки require-хуки не видят,
 * поэтому для них ставятся синхронные хуки import-in-the-middle (module.registerHooks).
 *
 * Включается только при заданном OTEL_EXPORTER_OTLP_ENDPOINT и OTEL_SDK_DISABLED != true.
 * Остальные параметры (OTEL_SERVICE_NAME, OTEL_TRACES_SAMPLER, OTEL_RESOURCE_ATTRIBUTES)
 * SDK читает из окружения сам. Любая ошибка инициализации и экспорта только логируется:
 * недоступный коллектор не должен ронять приложение.
 */
import { diag, DiagLogLevel, type DiagLogger } from '@opentelemetry/api';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { AmqplibInstrumentation } from '@opentelemetry/instrumentation-amqplib';
import { ExpressInstrumentation } from '@opentelemetry/instrumentation-express';
import { HttpInstrumentation } from '@opentelemetry/instrumentation-http';
import { IORedisInstrumentation } from '@opentelemetry/instrumentation-ioredis';
import { NestInstrumentation } from '@opentelemetry/instrumentation-nestjs-core';
import { PgInstrumentation } from '@opentelemetry/instrumentation-pg';
import { PinoInstrumentation } from '@opentelemetry/instrumentation-pino';
import { UndiciInstrumentation } from '@opentelemetry/instrumentation-undici';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { NodeSDK } from '@opentelemetry/sdk-node';
import { BatchSpanProcessor } from '@opentelemetry/sdk-trace';
import { ATTR_SERVICE_NAME } from '@opentelemetry/semantic-conventions';
import {
  register as registerEsmHooks,
  supportsSyncHooks,
} from 'import-in-the-middle/register-hooks.mjs';

import { IGNORED_TELEMETRY_PATH, isTracingEnabled } from './config/app.config';
import { UrlSanitizingSpanProcessor } from './tracing.sanitizer';

const DEFAULT_SERVICE_NAME = 'hsd-api';
const EXPORT_TIMEOUT_MS = 5000;

// Параметры запроса, значения которых не должны попадать в спаны
const REDACTED_QUERY_PARAMS = [
  'sig',
  'Signature',
  'AWSAccessKeyId',
  'X-Goog-Signature',
  'X-Amz-Signature',
  'X-Amz-Credential',
  'X-Amz-Security-Token',
  'token',
  'code',
  'secret',
  'password',
  'key',
  'api_key',
];

// Пакеты, которые попадают в ESM-граф Nest 12 и при этом инструментированы.
// Остальные (pg, ioredis, amqplib, pino) грузятся через require и патчатся require-хуками.
// Внутренние файлы @nestjs/core (router-execution-context и т.п.) тоже входят в фильтр.
const ESM_INSTRUMENTED_MODULES = [
  '@nestjs/core',
  'express',
  /[\\/]node_modules[\\/]@nestjs[\\/]core[\\/]/,
  /[\\/]node_modules[\\/]express[\\/]/,
];

const writeDiag = (level: string, message: string, args: unknown[]) => {
  const details = args
    .map((arg) => {
      if (arg instanceof Error) {
        return arg.message;
      }

      return typeof arg === 'string' ? arg : JSON.stringify(arg);
    })
    .join(' ');

  process.stderr.write(
    `${JSON.stringify({
      level: level === 'error' ? 50 : 40,
      time: Date.now(),
      context: 'OpenTelemetry',
      msg: details ? `${message} ${details}` : message,
    })}\n`,
  );
};

// Ошибки SDK и экспортёра идут одной JSON-строкой в stderr (без console.*)
const diagLogger: DiagLogger = {
  error: (message, ...args) => writeDiag('error', message, args),
  warn: (message, ...args) => writeDiag('warn', message, args),
  info: () => undefined,
  debug: () => undefined,
  verbose: () => undefined,
};

export const startTracing = (
  env: NodeJS.ProcessEnv = process.env,
): NodeSDK | undefined => {
  if (!isTracingEnabled(env)) {
    return undefined;
  }

  try {
    diag.setLogger(diagLogger, DiagLogLevel.WARN);

    // Без хуков останутся только спаны http, pg, ioredis и т.д., без спанов Nest и Express
    if (supportsSyncHooks()) {
      registerEsmHooks({ include: ESM_INSTRUMENTED_MODULES });
    } else {
      writeDiag(
        'warn',
        `Node ${process.versions.node} has no synchronous module hooks, Nest and Express spans are off`,
        [],
      );
    }

    const sdk = new NodeSDK({
      resource: resourceFromAttributes({
        [ATTR_SERVICE_NAME]:
          env.OTEL_SERVICE_NAME?.trim() || DEFAULT_SERVICE_NAME,
      }),
      spanProcessors: [
        // url.full без query (nestjs-core пишет её как есть)
        new UrlSanitizingSpanProcessor(),
        new BatchSpanProcessor({
          exporter: new OTLPTraceExporter({ timeoutMillis: EXPORT_TIMEOUT_MS }),
        }),
      ],
      instrumentations: [
        new HttpInstrumentation({
          ignoreIncomingRequestHook: (req) =>
            IGNORED_TELEMETRY_PATH.test(req.url ?? ''),
          redactedQueryParams: REDACTED_QUERY_PARAMS,
          redactedQueryParamsServer: REDACTED_QUERY_PARAMS,
        }),
        new ExpressInstrumentation(),
        new NestInstrumentation(),
        // enhancedDatabaseReporting не включаем: параметры SQL в спаны не пишем.
        // requireParentSpan: запросы вне HTTP-запроса (health, фоновые задачи)
        // не создают корневых спанов.
        new PgInstrumentation({ requireParentSpan: true }),
        // BullMQ постоянно шлёт blocking-команды в Redis: без родителя это шум
        new IORedisInstrumentation({
          requireParentSpan: true,
          // только имя команды: ключи кэша могут содержать email, телефон, id
          dbStatementSerializer: (cmdName) => cmdName,
        }),
        new UndiciInstrumentation(),
        new AmqplibInstrumentation(),
        new PinoInstrumentation({ disableLogSending: true }),
      ],
    });

    sdk.start();

    process.once('SIGTERM', () => {
      sdk
        .shutdown()
        .catch((error: unknown) =>
          writeDiag('error', 'Tracing shutdown failed', [error]),
        );
    });

    return sdk;
  } catch (error) {
    writeDiag('error', 'Tracing initialization failed, tracing is off', [
      error,
    ]);

    return undefined;
  }
};

startTracing();
