import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

const DEFAULT_MIN_SCORE = 0.5;
const DEFAULT_VERIFY_URL = 'https://www.google.com/recaptcha/api/siteverify';

interface SiteVerifyResponse {
  success: boolean;
  score?: number;
  action?: string;
  hostname?: string;
  'error-codes'?: string[];
}

export interface CaptchaExpectation {
  /** `action` из `grecaptcha.execute` на клиенте */
  action: string;
  remoteIp?: string;
}

@Injectable()
export class CaptchaService {
  private readonly logger = new Logger(CaptchaService.name);
  private readonly GOOGLE_CAPTCHA_SECRET_KEY: string;
  /** Подмена только для Playwright в CI (заглушка siteverify); в production запрещена схемой env. */
  private readonly VERIFY_URL: string;
  private readonly minScore: number;
  /** Пустой набор: hostname не проверяется (только вне production, см. конструктор). */
  private readonly allowedHostnames: ReadonlySet<string>;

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
    this.minScore = this.readMinScore();
    this.allowedHostnames = this.readAllowedHostnames();
  }

  async verify(
    captchaToken: string,
    { action, remoteIp }: CaptchaExpectation,
  ): Promise<boolean> {
    let data: SiteVerifyResponse;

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

      data = (await response.json()) as SiteVerifyResponse;
    } catch (error) {
      this.logger.error(
        'Error connecting to reCAPTCHA API',
        error instanceof Error ? error.stack : String(error),
      );
      return false;
    }

    const reason = this.rejectReason(data, action);

    if (reason) {
      // Токен и IP в лог не пишем: только причина и то, что вернул Google
      this.logger.warn(
        `Captcha rejected: ${reason} (expected action "${action}", got action "${data.action ?? ''}", hostname "${data.hostname ?? ''}", score ${data.score ?? 'n/a'}, errors ${(data['error-codes'] ?? []).join(',') || 'none'})`,
      );
      return false;
    }

    return true;
  }

  private rejectReason(
    data: SiteVerifyResponse,
    expectedAction: string,
  ): string | null {
    if (!data.success) {
      return 'not successful';
    }

    if (data.action !== expectedAction) {
      return 'action mismatch';
    }

    if (
      this.allowedHostnames.size > 0 &&
      !this.allowedHostnames.has((data.hostname ?? '').toLowerCase())
    ) {
      return 'hostname not allowed';
    }

    if ((data.score ?? 0) < this.minScore) {
      return 'score below threshold';
    }

    return null;
  }

  private readMinScore(): number {
    const raw = this.configService.get<number | string>('CAPTCHA_MIN_SCORE');
    const value = raw === undefined || raw === '' ? NaN : Number(raw);

    return Number.isFinite(value) && value >= 0 && value <= 1
      ? value
      : DEFAULT_MIN_SCORE;
  }

  /**
   * CAPTCHA_ALLOWED_HOSTNAMES (через запятую), иначе хост из CLIENT_URL:
   * reCAPTCHA сообщает hostname страницы, где получен токен, а это сайт web.
   */
  private readAllowedHostnames(): ReadonlySet<string> {
    const explicit = this.configService.get<string>(
      'CAPTCHA_ALLOWED_HOSTNAMES',
    );
    const list = explicit
      ? explicit.split(',')
      : [this.hostnameOf(this.configService.get<string>('CLIENT_URL'))];
    const hostnames = new Set(
      list.map((h) => h.trim().toLowerCase()).filter(Boolean),
    );

    if (
      hostnames.size === 0 &&
      this.configService.get<string>('NODE_ENV') === 'production'
    ) {
      throw new Error(
        'Captcha hostname check needs CAPTCHA_ALLOWED_HOSTNAMES or CLIENT_URL in production',
      );
    }

    return hostnames;
  }

  private hostnameOf(url: string | undefined): string {
    if (!url) {
      return '';
    }

    try {
      return new URL(url).hostname;
    } catch {
      return '';
    }
  }
}
