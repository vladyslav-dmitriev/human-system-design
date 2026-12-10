import { Inject, Injectable } from '@nestjs/common';

import { MetricsService } from '../metrics.service';

/**
 * Бизнес-счётчики. Кардинальность закрыта: значения меток берутся только из списков
 * ниже, всё остальное сводится к `other` / `unknown`. Ни id пользователей, ни email,
 * ни номеров телефонов, ни id событий Stripe в метки не попадают.
 */
export type RegistrationStatus = 'created' | 'email_taken';
export type PaymentType =
  | 'subscription_purchase'
  | 'subscription_upgrade'
  | 'one_time_purchase';
export type PaymentStatus = 'succeeded' | 'failed';
export type WebhookStatus =
  | 'accepted'
  | 'duplicate'
  | 'ignored'
  | 'invalid_signature'
  | 'enqueue_failed';
export type SendStatus = 'sent' | 'failed';
export type SmsStatus = SendStatus | 'rate_limited';

/** Типы Stripe-событий, которые обрабатывает WebhookService; остальные идут как `other`. */
const STRIPE_EVENT_TYPES = [
  'invoice.paid',
  'payment_intent.succeeded',
  'customer.subscription.updated',
  'customer.subscription.deleted',
] as const;

const EMAIL_PROVIDERS = ['sendgrid', 'resend'] as const;

const pick = (
  allowed: readonly string[],
  value: string | undefined,
  fallback: string,
): string =>
  value !== undefined && allowed.includes(value) ? value : fallback;

@Injectable()
export class BusinessMetrics {
  constructor(
    @Inject(MetricsService) private readonly metrics: MetricsService,
  ) {}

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

  sms(provider: 'twilio', status: SmsStatus) {
    this.metrics.smsSent.labels(provider, status).inc();
  }

  /** Задача исчерпала все попытки (метрика жива, даже если задачу потом удалили из Redis). */
  jobExhausted(queue: string) {
    this.metrics.jobsExhausted.labels(queue).inc();
  }
}
