import { describe, expect, it } from "vitest";
import type { ErrorEvent } from "@sentry/nextjs";
import {
  SENTRY_DATA_COLLECTION,
  SENTRY_DENY_URLS,
  scrubEvent,
  stripUrlSecrets,
} from "./sentry";

describe("stripUrlSecrets", () => {
  it("убирает query и hash", () => {
    expect(
      stripUrlSecrets("https://app.test/en/verify-email?token=abc#frag"),
    ).toBe("https://app.test/en/verify-email");
  });

  it("не трогает URL без query", () => {
    expect(stripUrlSecrets("/en/dashboard")).toBe("/en/dashboard");
  });

  it("оставляет не-строки как есть", () => {
    expect(stripUrlSecrets(undefined)).toBeUndefined();
    expect(stripUrlSecrets(42)).toBe(42);
  });
});

describe("scrubEvent", () => {
  const makeEvent = (): ErrorEvent =>
    ({
      type: undefined,
      user: { id: "u1", email: "a@b.c", ip_address: "1.2.3.4", username: "x" },
      request: {
        url: "https://app.test/en/reset?token=secret",
        cookies: { session: "s" },
        headers: { cookie: "session=s", authorization: "Bearer t" },
        data: { password: "p" },
        query_string: "token=secret",
      },
      breadcrumbs: [
        { category: "navigation", data: { from: "/a?x=1", to: "/b?y=2" } },
        {
          category: "fetch",
          data: { url: "https://api.test/me?t=1", method: "GET" },
        },
        { category: "console", message: "hello" },
      ],
    }) as ErrorEvent;

  it("оставляет в user только id", () => {
    expect(scrubEvent(makeEvent()).user).toEqual({ id: "u1" });
  });

  it("удаляет user, если id нет", () => {
    const event = makeEvent();
    event.user = { email: "a@b.c" };
    expect(scrubEvent(event).user).toBeUndefined();
  });

  it("удаляет cookie, заголовки, тело и query запроса", () => {
    const { request } = scrubEvent(makeEvent());
    expect(request).toEqual({ url: "https://app.test/en/reset" });
  });

  it("чистит query в URL хлебных крошек", () => {
    const { breadcrumbs } = scrubEvent(makeEvent());
    expect(breadcrumbs?.[0]?.data).toEqual({ from: "/a", to: "/b" });
    expect(breadcrumbs?.[1]?.data).toEqual({
      url: "https://api.test/me",
      method: "GET",
    });
    expect(breadcrumbs?.[2]?.message).toBe("hello");
  });

  it("переживает событие без request, user и breadcrumbs", () => {
    expect(() => scrubEvent({} as ErrorEvent)).not.toThrow();
  });
});

describe("настройки", () => {
  it("явно выключает сбор персональных данных", () => {
    expect(SENTRY_DATA_COLLECTION).toMatchObject({
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
    });
  });

  it("отсекает ошибки из расширений браузера", () => {
    const blocked = (url: string) =>
      SENTRY_DENY_URLS.some((re) => re.test(url));
    expect(blocked("chrome-extension://abc/script.js")).toBe(true);
    expect(blocked("moz-extension://abc/script.js")).toBe(true);
    expect(blocked("https://app.test/_next/static/chunk.js")).toBe(false);
  });
});
