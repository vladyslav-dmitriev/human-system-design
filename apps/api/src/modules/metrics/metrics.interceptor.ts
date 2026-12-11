import {
  Injectable,
  NestInterceptor,
  ExecutionContext,
  CallHandler,
  HttpException,
  Inject,
} from '@nestjs/common';
import { trace, TraceFlags } from '@opentelemetry/api';
import type { Request, Response } from 'express';
import type { LabelValues } from 'prom-client';
import { Observable, throwError } from 'rxjs';
import { catchError, tap } from 'rxjs/operators';

import { MetricsService } from './metrics.service';

const METRICS_ROUTE = '/metrics';

/**
 * Exemplar для гистограммы: trace_id запроса, только если трейс записывается (sampled).
 * Тип со строковыми ключами: типы prom-client ждут в exemplar имена меток самой метрики.
 */
const traceExemplar = (): LabelValues<string> | undefined => {
  const spanContext = trace.getActiveSpan()?.spanContext();

  return spanContext && spanContext.traceFlags & TraceFlags.SAMPLED
    ? { trace_id: spanContext.traceId }
    : undefined;
};

@Injectable()
export class MetricsInterceptor implements NestInterceptor {
  constructor(
    @Inject(MetricsService) private readonly metrics: MetricsService,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') {
      return next.handle();
    }

    // Note: 401/403 thrown by guards and 404s for unmatched routes never reach
    // interceptors (guards run before, the router 404 happens outside), so
    // totals and 4xx counts are understated for those cases.
    const req = context.switchToHttp().getRequest<Request>();
    const res = context.switchToHttp().getResponse<Response>();

    // Skip the scrape endpoint itself.
    const routePath = (req.route as { path?: string } | undefined)?.path;

    if (routePath === METRICS_ROUTE || req.path === METRICS_ROUTE) {
      return next.handle();
    }

    // Два аргумента выбирают перегрузку startTimer, которая принимает exemplar при остановке
    const endTimer = this.metrics.httpRequestDuration.startTimer(
      undefined,
      undefined,
    );
    // Берём сразу: здесь мы гарантированно в контексте запроса
    const exemplar = traceExemplar();
    let recorded = false;

    const record = (status: number) => {
      if (recorded) return;
      recorded = true;

      // Never use req.url: it contains ids/query strings (unbounded cardinality).
      const route: string = routePath || 'unknown';
      const method: string = req.method;
      const statusLabel = String(status);

      this.metrics.httpRequestsTotal.labels(method, route, statusLabel).inc();
      endTimer({ method, route, status: statusLabel }, exemplar);
    };

    return next.handle().pipe(
      tap({ next: () => record(res.statusCode) }),
      catchError((error: unknown) => {
        // Exception filters run after interceptors, so res.statusCode is not
        // yet set for errors: derive it from the exception.
        const status = error instanceof HttpException ? error.getStatus() : 500;
        record(status);

        return throwError(() => error);
      }),
    );
  }
}
