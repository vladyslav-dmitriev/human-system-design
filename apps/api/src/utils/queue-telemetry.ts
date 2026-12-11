/**
 * Трейсинг BullMQ через OpenTelemetry (интерфейс `telemetry` из bullmq 5).
 *
 * BullMQ кладёт контекст трейса в метаданные задачи при `add`, поэтому обработка
 * задачи (`process <queue>`) попадает в тот же трейс, что и HTTP-запрос, который
 * её поставил. Внутри обработки появляются и спаны Postgres и Redis: у них есть родитель.
 *
 * BullMQ трейсит и служебные операции воркера: опрос очереди (`getNextJob` раз в
 * несколько секунд), проверку зависших задач и т.п. Без родителя каждая из них стала
 * бы отдельным трейсом, поэтому спан создаём, только если операция в списке
 * TRACED_OPERATIONS или уже идёт внутри трейса (например, `complete` внутри `process`).
 *
 * Подключается только при включённом трейсинге (см. app.module.ts).
 */
import {
  context as otelContext,
  propagation,
  SpanKind as OtelSpanKind,
  SpanStatusCode,
  trace,
  type Context,
  type Span as OtelSpan,
  type Tracer as OtelTracer,
} from '@opentelemetry/api';
import {
  SpanKind,
  type Attributes,
  type ContextManager,
  type Exception,
  type Span,
  type SpanOptions,
  type Telemetry,
  type Time,
  type Tracer,
} from 'bullmq';

const TRACER_NAME = 'bullmq';

/** Операции, которые могут начинать трейс: постановка задачи и её обработка. */
const TRACED_OPERATIONS = new Set(['add', 'addBulk', 'process']);

const SPAN_KIND: Record<SpanKind, OtelSpanKind> = {
  [SpanKind.INTERNAL]: OtelSpanKind.INTERNAL,
  [SpanKind.SERVER]: OtelSpanKind.SERVER,
  [SpanKind.CLIENT]: OtelSpanKind.CLIENT,
  [SpanKind.PRODUCER]: OtelSpanKind.PRODUCER,
  [SpanKind.CONSUMER]: OtelSpanKind.CONSUMER,
};

const toError = (exception: Exception): Error | string => {
  if (typeof exception === 'string') {
    return exception;
  }

  const error = new Error(exception.message ?? String(exception.code ?? ''));
  error.name = exception.name ?? 'Error';

  if (exception.stack) {
    error.stack = exception.stack;
  }

  return error;
};

/** Спан, который ничего не пишет и не меняет контекст (дочерние спаны тоже не появятся). */
class SkippedSpan implements Span<Context> {
  setSpanOnContext(ctx: Context): Context {
    return ctx;
  }
  setAttribute(): void {}
  setAttributes(): void {}
  addEvent(): void {}
  recordException(): void {}
  end(): void {}
}

class QueueSpan implements Span<Context> {
  constructor(private readonly span: OtelSpan) {}

  setSpanOnContext(ctx: Context): Context {
    return trace.setSpan(ctx, this.span);
  }

  setAttribute(key: string, value: Attributes[string]): void {
    if (value !== undefined) {
      this.span.setAttribute(key, value);
    }
  }

  setAttributes(attributes: Attributes): void {
    this.span.setAttributes(attributes);
  }

  addEvent(name: string, attributes?: Attributes): void {
    this.span.addEvent(name, attributes);
  }

  // BullMQ вызывает это, когда обработчик задачи бросил исключение: помечаем спан ошибкой
  recordException(exception: Exception, time?: Time): void {
    const error = toError(exception);
    this.span.recordException(error, time);
    this.span.setStatus({
      code: SpanStatusCode.ERROR,
      message: typeof error === 'string' ? error : error.message,
    });
  }

  end(): void {
    this.span.end();
  }
}

/** Имя спана BullMQ: `<operation> <destination>` или просто `<operation>`. */
const operationOf = (spanName: string): string => spanName.split(' ', 1)[0];

class QueueTracer implements Tracer<Context> {
  constructor(private readonly tracer: OtelTracer) {}

  startSpan(name: string, options?: SpanOptions, ctx?: Context): Span<Context> {
    const parentContext = ctx ?? otelContext.active();
    const hasParent = trace.getSpan(parentContext) !== undefined;

    if (!hasParent && !TRACED_OPERATIONS.has(operationOf(name))) {
      return new SkippedSpan();
    }

    return new QueueSpan(
      this.tracer.startSpan(
        name,
        {
          kind: SPAN_KIND[options?.kind ?? SpanKind.INTERNAL],
          attributes: { 'messaging.system': 'bullmq' },
        },
        parentContext,
      ),
    );
  }
}

/** Контекст трейса в метаданных задачи: W3C traceparent/tracestate в JSON. */
class QueueContextManager implements ContextManager<Context> {
  with<A extends (...args: unknown[]) => unknown>(
    ctx: Context,
    fn: A,
  ): ReturnType<A> {
    return otelContext.with(ctx, () => fn() as ReturnType<A>);
  }

  active(): Context {
    return otelContext.active();
  }

  getMetadata(ctx: Context): string {
    const carrier: Record<string, string> = {};
    propagation.inject(ctx, carrier);

    return JSON.stringify(carrier);
  }

  fromMetadata(activeContext: Context, metadata: string): Context {
    try {
      const carrier = JSON.parse(metadata) as Record<string, string>;

      return propagation.extract(activeContext, carrier);
    } catch {
      // Битые метаданные не должны мешать обработке задачи
      return activeContext;
    }
  }
}

export const createQueueTelemetry = (
  tracer: OtelTracer = trace.getTracer(TRACER_NAME),
): Telemetry<Context> => ({
  tracer: new QueueTracer(tracer),
  contextManager: new QueueContextManager(),
});
