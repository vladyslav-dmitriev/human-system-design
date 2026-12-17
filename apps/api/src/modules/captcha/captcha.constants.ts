/** Ключ метаданных: ожидаемый `action` reCAPTCHA v3 у маршрута (см. `@Captcha`). */
export const CAPTCHA_ACTION = 'captcha:action';

/** Действия, которые web передаёт в `grecaptcha.execute` (apps/web, `getCaptchaToken`). */
export type CaptchaAction = 'login' | 'register';
