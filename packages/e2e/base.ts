import { test as base, type BrowserContext } from "@playwright/test";

/**
 * reCAPTCHA v3 в CI: настоящий Google даёт headless-браузеру низкий score, и вход
 * с регистрацией падают. При E2E_STUB_CAPTCHA=true скрипт api.js подменяется
 * заглушкой: execute отдаёт токен `e2e:<action>`. api в CI проверяет его через
 * GOOGLE_CAPTCHA_VERIFY_URL у заглушки siteverify (ci/captcha-stub.mjs).
 * Локально и против настоящего стека флаг не задаётся, работает настоящая капча.
 */
const CAPTCHA_STUB = `
window.grecaptcha = {
  ready: function (callback) { callback(); },
  execute: function (_siteKey, options) {
    return Promise.resolve("e2e:" + ((options && options.action) || ""));
  },
};
`;

export async function stubCaptcha(context: BrowserContext): Promise<void> {
  if (process.env.E2E_STUB_CAPTCHA !== "true") {
    return;
  }

  await context.route("https://www.google.com/recaptcha/**", (route) =>
    route.fulfill({ contentType: "text/javascript", body: CAPTCHA_STUB }),
  );
}

/** `test` из Playwright, у которого каждый контекст получает заглушку капчи (если включена). */
export const test = base.extend({
  context: async ({ context }, use) => {
    await stubCaptcha(context);
    await use(context);
  },
});

export { expect, type Page } from "@playwright/test";
