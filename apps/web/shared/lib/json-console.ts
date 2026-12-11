/**
 * JSON-логи сервера Next.js (только рантайм nodejs, вызывается из instrumentation.ts).
 *
 * Перехватывает console.* (и собственные логи Next: «▲ Next.js», «⨯ Error ...», и наши console.error)
 * и печатает одну JSON-строку на вызов в формате pino, как у api: `level` (30 info, 40 warn, 50 error),
 * `time`, `msg`, а внутри трейса ещё `trace_id`, `span_id`, `trace_flags`. Стек ошибки остаётся в `msg`
 * одной строкой, поэтому в Loki одна запись на ошибку, а поле trace_id открывает трейс (derived field hsd-logs).
 *
 * Включается переменной LOG_FORMAT=json (задана в infra/helm/app/values-prod.yaml); локально логи остаются как были.
 */
import { trace, type SpanContext } from "@opentelemetry/api";
import { format } from "node:util";

type Writable = { write: (chunk: string) => unknown };

type JsonConsoleOptions = {
  stdout?: Writable;
  stderr?: Writable;
  getSpanContext?: () => SpanContext | undefined;
  now?: () => number;
};

const LEVELS = {
  debug: 20,
  log: 30,
  info: 30,
  warn: 40,
  error: 50,
} as const;

type ConsoleMethod = keyof typeof LEVELS;

// Цветовые коды терминала (Next красит префиксы, если думает, что вывод в TTY)
// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;]*m/g;

const activeSpanContext = (): SpanContext | undefined =>
  trace.getActiveSpan()?.spanContext();

export const isJsonLogFormat = (
  env: Record<string, string | undefined> = process.env,
) => env.LOG_FORMAT?.trim().toLowerCase() === "json";

/** Одна запись лога в формате pino */
export const toJsonLine = (
  method: ConsoleMethod,
  args: unknown[],
  spanContext: SpanContext | undefined,
  time: number,
): string =>
  `${JSON.stringify({
    level: LEVELS[method],
    time,
    msg: format(...args).replace(ANSI, ""),
    ...(spanContext && {
      trace_id: spanContext.traceId,
      span_id: spanContext.spanId,
      trace_flags: `0${spanContext.traceFlags.toString(16)}`,
    }),
  })}\n`;

let installed = false;

/** Заменяет console.debug/log/info/warn/error на вывод JSON. Повторный вызов ничего не делает. */
export const installJsonConsole = ({
  stdout = process.stdout,
  stderr = process.stderr,
  getSpanContext = activeSpanContext,
  now = Date.now,
}: JsonConsoleOptions = {}): void => {
  if (installed) return;
  installed = true;

  for (const method of Object.keys(LEVELS) as ConsoleMethod[]) {
    const stream = LEVELS[method] >= LEVELS.warn ? stderr : stdout;
    console[method] = (...args: unknown[]) => {
      try {
        stream.write(toJsonLine(method, args, getSpanContext(), now()));
      } catch {
        // Логирование не должно ронять запрос
      }
    };
  }
};
