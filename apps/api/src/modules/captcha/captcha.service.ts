import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

const THRESHOLD = 0.5;
const DEFAULT_VERIFY_URL = 'https://www.google.com/recaptcha/api/siteverify';

@Injectable()
export class CaptchaService {
  private readonly logger = new Logger(CaptchaService.name);
  private readonly GOOGLE_CAPTCHA_SECRET_KEY: string;
  /** Подмена только для Playwright в CI (заглушка siteverify); в production запрещена схемой env. */
  private readonly VERIFY_URL: string;

  constructor(
    @Inject(ConfigService) private readonly configService: ConfigService,
  ) {
    const apiKey = this.configService.get<string>('GOOGLE_CAPTCHA_SECRET_KEY');

    if (!apiKey) {
      throw new Error('GOOGLE_CAPTCHA_SECRET_KEY is not defined');
    }

    this.GOOGLE_CAPTCHA_SECRET_KEY = apiKey;
    this.VERIFY_URL =
      this.configService.get<string>('GOOGLE_CAPTCHA_VERIFY_URL') ||
      DEFAULT_VERIFY_URL;
  }

  async verify(captchaToken: string, remoteIp?: string): Promise<boolean> {
    try {
      const params = new URLSearchParams();

      params.append('secret', this.GOOGLE_CAPTCHA_SECRET_KEY);
      params.append('response', captchaToken);
      params.append('remoteip', remoteIp ?? '');

      const response = await fetch(this.VERIFY_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: params.toString(),
      });

      const data = (await response.json()) as {
        success: boolean;
        score?: number;
      };

      return data.success && (data.score ?? 0) >= THRESHOLD;
    } catch (error) {
      this.logger.error(
        'Error connecting to reCAPTCHA API',
        error instanceof Error ? error.stack : String(error),
      );
      return false;
    }
  }
}
