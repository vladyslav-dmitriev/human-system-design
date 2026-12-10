import type { Context } from '@opentelemetry/api';
import type {
  ReadableSpan,
  Span,
  SpanProcessor,
} from '@opentelemetry/sdk-trace';

const URL_ATTRIBUTES = ['url.full', 'http.url'];

/** Убирает query-строку и fragment: в значениях могут быть токены и персональные данные. */
export const stripQuery = (url: string): string => url.split(/[?#]/, 1)[0];

/**
 * Не все инструментации редактируют query в `url.full` (nestjs-core пишет его как есть).
 * Процессор при старте спана заменяет такие значения на URL без query.
 */
export class UrlSanitizingSpanProcessor implements SpanProcessor {
  onStart(span: Span, _parentContext: Context): void {
    for (const key of URL_ATTRIBUTES) {
      const value = (span as unknown as ReadableSpan).attributes?.[key];

      if (typeof value === 'string' && /[?#]/.test(value)) {
        span.setAttribute(key, stripQuery(value));
      }
    }
  }

  onEnd(): void {}

  forceFlush(): Promise<void> {
    return Promise.resolve();
  }

  shutdown(): Promise<void> {
    return Promise.resolve();
  }
}
