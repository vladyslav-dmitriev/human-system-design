import { Inject, Injectable, OnModuleInit } from '@nestjs/common';

import { MetricsService } from '../metrics.service';

/**
 * Бизнес-счётчики. Кардинальность закрыта: значения меток берутся только из списков
 * ниже, всё остальное сводится к `other` / `unknown`. Ни id пользователей, ни email,
 * ни номеров телефонов, ни id событий Stripe в метки не попадают.
 */
export const REGISTRATION_STATUSES = ['created', 'email_taken'] as const;
export const PAYMENT_TYPES = [
  'subscription_purchase',
  'subscription_upgrade',
  'one_time_purchase',
] as const;
export const PAYMENT_STATUSES = ['succeeded', 'failed'] as const;
export const WEBHOOK_STATUSES = [
  'accepted',
  'duplicate',
  'ignored',
  'invalid_signature',
  'enqueue_failed',
] as const;
export const SEND_STATUSES = ['sent', 'failed'] as const;
export const SMS_STATUSES = [...SEND_STATUSES, 'rate_limited'] as const;

export type RegistrationStatus = (typeof REGISTRATION_STATUSES)[number];
export type PaymentType = (typeof PAYMENT_TYPES)[number];
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];
export type WebhookStatus = (typeof WEBHOOK_STATUSES)[number];
export type SendStatus = (typeof SEND_STATUSES)[number];
export type SmsStatus = (typeof SMS_STATUSES)[number];

/** Типы Stripe-событий, которые обрабатывает WebhookService; остальные идут как `other`. */
export const STRIPE_EVENT_TYPES = [
  'invoice.paid',
  'payment_intent.succeeded',
  'customer.subscription.updated',
  'customer.subscription.deleted',
] as const;

/** Провайдеры писем; всё остальное (в том числе undefined) идёт как `unknown`. */
export const EMAIL_PROVIDERS = ['sendgrid', 'resend'] as const;
export const SMS_PROVIDERS = ['twilio'] as const;

const pick = (
  allowed: readonly string[],
  value: string | undefined,
  fallback: string,
): string =>
  value !== undefined && allowed.includes(value) ? value : fallback;

@Injectable()
export class BusinessMetrics implements OnModuleInit {
  constructor(
    @Inject(MetricsService) private readonly metrics: MetricsService,
  ) {}

  /**
   * Prometheus-клиент отдаёт серию счётчика только после первого `inc()`, и `increase()`
   * в алертах не видит первое событие после рестарта пода (серии «не было», затем «1»).
   * Поэтому все достижимые комбинации меток создаются нулём при старте. Новых значений
   * меток это не добавляет: списки те же, что и у методов ниже.
   */
  onModuleInit() {
    this.initSeries();
  }

  /** Создаёт серии счётчиков со значением 0 (идемпотентно: существующие значения не трогает). */
  initSeries(): void {
    const { userRegistrations, payments, stripeWebhookEvents } = this.metrics;
    const { emailsSent, smsSent } = this.metrics;

    for (const status of REGISTRATION_STATUSES) {
      userRegistrations.labels(status).inc(0);
    }

    for (const type of PAYMENT_TYPES) {
      for (const status of PAYMENT_STATUSES) {
        payments.labels(type, status).inc(0);
      }
    }

    for (const status of WEBHOOK_STATUSES) {
      // invalid_signature приходит без разобранного события: тип всегда `unknown`
      const eventTypes =
        status === 'invalid_signature'
          ? ['unknown']
          : [...STRIPE_EVENT_TYPES, 'other'];

      for (const eventType of eventTypes) {
        stripeWebhookEvents.labels(eventType, status).inc(0);
      }
    }

    for (const provider of [...EMAIL_PROVIDERS, 'unknown']) {
      for (const status of SEND_STATUSES) {
        emailsSent.labels(provider, status).inc(0);
      }
    }

    for (const provider of SMS_PROVIDERS) {
      for (const status of SMS_STATUSES) {
        smsSent.labels(provider, status).inc(0);
      }
    }
  }

  registration(status: RegistrationStatus) {
    this.metrics.userRegistrations.labels(status).inc();
  }

  payment(type: PaymentType, status: PaymentStatus) {
    this.metrics.payments.labels(type, status).inc();
  }

  stripeWebhook(eventType: string | undefined, status: WebhookStatus) {
    this.metrics.stripeWebhookEvents
      .labels(
        status === 'invalid_signature'
          ? 'unknown'
          : pick(STRIPE_EVENT_TYPES, eventType, 'other'),
        status,
      )
      .inc();
  }

  email(provider: string | undefined, status: SendStatus) {
    this.metrics.emailsSent
      .labels(pick(EMAIL_PROVIDERS, provider, 'unknown'), status)
      .inc();
  }

  sms(provider: (typeof SMS_PROVIDERS)[number], status: SmsStatus) {
    this.metrics.smsSent.labels(provider, status).inc();
  }

  /** Задача исчерпала все попытки (метрика жива, даже если задачу потом удалили из Redis). */
  jobExhausted(queue: string) {
    this.metrics.jobsExhausted.labels(queue).inc();
  }
}
