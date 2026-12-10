import {
  Inject,
  Injectable,
  InternalServerErrorException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Resend } from 'resend';

import type { EmailMessage, IEmailService } from '../email.interface';
import { emailSendFailed } from './provider-error';

@Injectable()
export class RecendService implements IEmailService {
  readonly providerName = 'resend';
  private readonly resend: Resend;
  private readonly defaultFrom: string | undefined;

  constructor(
    @Inject(ConfigService) private readonly configService: ConfigService,
  ) {
    const apiKey = this.configService.get<string>('RESEND_API_KEY');

    if (!apiKey) {
      throw new Error('RESEND_API_KEY is not defined');
    }

    // Проверяется при отправке: валидацию EMAIL_FROM в конфиге добавляет platform
    this.defaultFrom = this.configService.get<string>('EMAIL_FROM');
    this.resend = new Resend(apiKey);
  }

  // Отправитель из EMAIL_FROM, поле from сообщения его переопределяет
  async sendEmail({ from, to, subject, html }: EmailMessage) {
    const sender = from ?? this.defaultFrom;

    if (!sender) {
      throw new InternalServerErrorException('EMAIL_FROM is not configured');
    }

    // SDK Resend не бросает исключение при отказе API, а возвращает { data, error }
    let result: Awaited<ReturnType<Resend['emails']['send']>>;

    try {
      result = await this.resend.emails.send({
        from: sender,
        to,
        subject,
        html,
      });
    } catch (error) {
      throw emailSendFailed('resend', error);
    }

    if (result.error) {
      throw emailSendFailed('resend', result.error);
    }
  }
}
