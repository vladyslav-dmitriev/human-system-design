import {
  Injectable,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Inject,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';

import { CaptchaService } from '../captcha.service';
import { CAPTCHA_ACTION, type CaptchaAction } from '../captcha.constants';

/** Подключается через `@Captcha('<action>')`, а не напрямую `@UseGuards`. */
@Injectable()
export class CaptchaGuard implements CanActivate {
  constructor(
    @Inject(CaptchaService) private readonly captchaService: CaptchaService,
    @Inject(Reflector) private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const action = this.reflector.getAllAndOverride<CaptchaAction | undefined>(
      CAPTCHA_ACTION,
      [context.getHandler(), context.getClass()],
    );

    if (!action) {
      // Ошибка разработчика: guard без ожидаемого action пропускал бы любой токен
      throw new Error('CaptchaGuard requires @Captcha(action) on the route');
    }

    const request = context.switchToHttp().getRequest<Request>();
    const body = request.body as { captchaToken?: string } | undefined;
    const headerToken = request.headers['x-captcha-token'];

    const token =
      body?.captchaToken ||
      (Array.isArray(headerToken) ? headerToken[0] : headerToken);

    if (!token) {
      throw new ForbiddenException('Captcha token is missing');
    }

    const isValid = await this.captchaService.verify(token, {
      action,
      remoteIp: request.ip,
    });

    if (!isValid) {
      throw new ForbiddenException('Invalid captcha token');
    }

    return true;
  }
}
