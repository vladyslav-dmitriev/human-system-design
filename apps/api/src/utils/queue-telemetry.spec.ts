import {
  context,
  propagation,
  ROOT_CONTEXT,
  SpanKind as OtelSpanKind,
  SpanStatusCode,
  trace,
  type TextMapPropagator,
} from '@opentelemetry/api';
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TracerProvider,
} from '@opentelemetry/sdk-trace';
import { SpanKind } from 'bullmq';

import { createQueueTelemetry } from './queue-telemetry';

// Минимальный W3C-пропагатор: только traceparent, этого хватает для проверки
const traceparentPropagator: TextMapPropagator = {
  inject(ctx, carrier, setter) {
    const spanContext = trace.getSpanContext(ctx);

    if (spanContext) {
      setter.set(
        carrier,
        'traceparent',
        `00-${spanContext.traceId}-${spanContext.spanId}-01`,
      );
    }
  },
  extract(ctx, carrier, getter) {
    const value = getter.get(carrier, 'traceparent');
    const [, traceId, spanId] = String(value ?? '').split('-');

    return traceId
      ? trace.setSpanContext(ctx, {
          traceId,
          spanId,
          traceFlags: 1,
          isRemote: true,
        })
      : ctx;
  },
  fields: () => ['traceparent'],
};

describe('createQueueTelemetry', () => {
  const exporter = new InMemorySpanExporter();
  const provider = new TracerProvider({
    spanProcessors: [new SimpleSpanProcessor({ exporter })],
  });
  const tracer = provider.getTracer('test');
  const telemetry = createQueueTelemetry(tracer);

  beforeAll(() => propagation.setGlobalPropagator(traceparentPropagator));
  afterAll(() => propagation.disable());
  afterEach(() => exporter.reset());

  // SimpleSpanProcessor в sdk-trace 3 экспортирует асинхронно
  const finishedSpans = async () => {
    await provider.forceFlush();

    return exporter.getFinishedSpans();
  };

  it('creates a root producer span for add', async () => {
    const span = telemetry.tracer.startSpan(
      'add email-queue.send-verification-email',
      { kind: SpanKind.PRODUCER },
      ROOT_CONTEXT,
    );
    span.setAttributes({ 'bullmq.queue.name': 'email-queue' });
    span.end();

    const [finished] = await finishedSpans();
    expect(finished.name).toBe('add email-queue.send-verification-email');
    expect(finished.kind).toBe(OtelSpanKind.PRODUCER);
    expect(finished.attributes).toMatchObject({
      'messaging.system': 'bullmq',
      'bullmq.queue.name': 'email-queue',
    });
  });

  it.each(['getNextJob email-queue', 'moveStalledJobsToWait pdf-queue'])(
    'skips housekeeping without a parent: %s',
    async (name) => {
      const span = telemetry.tracer.startSpan(
        name,
        { kind: SpanKind.INTERNAL },
        ROOT_CONTEXT,
      );

      // Контекст не меняется: дочерние спаны (Redis) не получат родителя
      expect(span.setSpanOnContext(ROOT_CONTEXT)).toBe(ROOT_CONTEXT);
      span.end();
      expect(await finishedSpans()).toHaveLength(0);
    },
  );

  it('keeps an internal operation inside an existing trace', async () => {
    const parent = tracer.startSpan('process email-queue');
    const parentContext = trace.setSpan(ROOT_CONTEXT, parent);

    telemetry.tracer
      .startSpan(
        'complete email-queue',
        { kind: SpanKind.INTERNAL },
        parentContext,
      )
      .end();
    parent.end();

    const complete = (await finishedSpans()).find(
      (s) => s.name === 'complete email-queue',
    );
    expect(complete?.parentSpanContext?.spanId).toBe(
      parent.spanContext().spanId,
    );
  });

  it('marks the span as error on recordException', async () => {
    const span = telemetry.tracer.startSpan(
      'process pdf-queue',
      { kind: SpanKind.CONSUMER },
      ROOT_CONTEXT,
    );
    span.recordException({ name: 'TypeError', message: 'boom' });
    span.end();

    const [finished] = await finishedSpans();
    expect(finished.status).toEqual({
      code: SpanStatusCode.ERROR,
      message: 'boom',
    });
    expect(finished.events[0]?.name).toBe('exception');
  });

  it('carries the trace from add to process through job metadata', async () => {
    const producer = telemetry.tracer.startSpan(
      'add pdf-queue.create-pdf-invoice',
      { kind: SpanKind.PRODUCER },
      ROOT_CONTEXT,
    );
    const metadata = telemetry.contextManager.getMetadata(
      producer.setSpanOnContext(ROOT_CONTEXT),
    );
    producer.end();

    const consumerParent = telemetry.contextManager.fromMetadata(
      ROOT_CONTEXT,
      metadata,
    );
    telemetry.tracer
      .startSpan(
        'process pdf-queue',
        { kind: SpanKind.CONSUMER },
        consumerParent,
      )
      .end();

    const [add, processSpan] = await finishedSpans();
    expect(processSpan.spanContext().traceId).toBe(add.spanContext().traceId);
    expect(processSpan.parentSpanContext?.spanId).toBe(
      add.spanContext().spanId,
    );
  });

  it('ignores broken metadata', () => {
    expect(
      telemetry.contextManager.fromMetadata(ROOT_CONTEXT, '{not json'),
    ).toBe(ROOT_CONTEXT);
  });

  it('runs the callback in the given context', () => {
    const result = telemetry.contextManager.with(ROOT_CONTEXT, () => 42);
    expect(result).toBe(42);
    expect(telemetry.contextManager.active()).toBe(context.active());
  });
});
