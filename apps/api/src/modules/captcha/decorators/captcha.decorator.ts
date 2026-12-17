import { applyDecorators, SetMetadata, UseGuards } from '@nestjs/common';

import { CAPTCHA_ACTION, type CaptchaAction } from '../captcha.constants';
import { CaptchaGuard } from '../guards/captcha.guard';

/**
 * Маршрут требует токен reCAPTCHA v3, выданный для этого `action`.
 * Токен со страницы входа не подойдёт для регистрации и наоборот.
 */
export const Captcha = (action: CaptchaAction) =>
  applyDecorators(SetMetadata(CAPTCHA_ACTION, action), UseGuards(CaptchaGuard));
