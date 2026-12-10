export type EmailMessage = {
  from?: string;
  to: string;
  subject: string;
  html: string;
};

export interface IEmailService {
  /** Имя провайдера для метрик и логов (`sendgrid`, `resend`) */
  readonly providerName?: string;
  sendEmail(message: EmailMessage): Promise<void>;
}
