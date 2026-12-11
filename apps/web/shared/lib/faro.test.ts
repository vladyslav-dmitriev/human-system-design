import { afterEach, describe, expect, it, vi } from "vitest";

const { initializeFaro } = vi.hoisted(() => ({ initializeFaro: vi.fn() }));
vi.mock("@grafana/faro-web-sdk", () => {
  class Instrumentation {
    constructor(readonly options?: unknown) {}
  }
  return {
    initializeFaro,
    PerformanceInstrumentation: class extends Instrumentation {},
    SessionInstrumentation: class extends Instrumentation {},
    ViewInstrumentation: class extends Instrumentation {},
    WebVitalsInstrumentation: class extends Instrumentation {},
  };
});
vi.mock("@grafana/faro-web-tracing", () => ({
  TracingInstrumentation: class {
    constructor(readonly options?: unknown) {}
  },
}));

import { apiOriginPattern, beforeSend, scrubUrls } from "./faro";

describe("apiOriginPattern", () => {
  it("совпадает только с origin API", () => {
    const pattern = apiOriginPattern("https://api.example.com/v1");
    expect(pattern?.test("https://api.example.com/todo")).toBe(true);
    expect(pattern?.test("https://api.example.com")).toBe(true);
    expect(pattern?.test("https://api.example.com.evil.io/x")).toBe(false);
    expect(pattern?.test("https://evil.io/?u=https://api.example.com")).toBe(
      false,
    );
  });

  it.each([undefined, "", "not a url"])("нет шаблона для %s", (value) => {
    expect(apiOriginPattern(value)).toBeUndefined();
  });
});

describe("scrubUrls", () => {
  it("убирает query и hash во всех URL записи, остальное не трогает", () => {
    const item = {
      meta: {
        page: { url: "https://app.example.com/en/verify-email?token=secret" },
      },
      payload: {
        attributes: {
          "http.url": "https://api.example.com/auth?code=123#x",
          "http.method": "GET",
          note: "what? not a url",
        },
        list: ["/en/reset?token=abc", 42, null],
      },
    };
    expect(scrubUrls(item)).toEqual({
      meta: { page: { url: "https://app.example.com/en/verify-email" } },
      payload: {
        attributes: {
          "http.url": "https://api.example.com/auth",
          "http.method": "GET",
          note: "what? not a url",
        },
        list: ["/en/reset", 42, null],
      },
    });
  });

  it("beforeSend возвращает очищенную запись", () => {
    const item = { meta: { page: { url: "/en?x=1" } } };
    expect(beforeSend(item as never)).toEqual({
      meta: { page: { url: "/en" } },
    });
  });
});

describe("initFaro", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
    initializeFaro.mockReset();
  });

  it("ничего не делает без NEXT_PUBLIC_FARO_URL", async () => {
    vi.stubEnv("NEXT_PUBLIC_FARO_URL", "");
    const { initFaro } = await import("./faro");
    initFaro();
    expect(initializeFaro).not.toHaveBeenCalled();
  });

  it("включает Faro без ошибок и консоли, traceparent только в API", async () => {
    vi.stubEnv("NEXT_PUBLIC_FARO_URL", "https://faro.example.com/collect/k");
    vi.stubEnv("NEXT_PUBLIC_API_CLIENT_URL", "https://api.example.com");
    const { initFaro } = await import("./faro");
    initFaro();

    expect(initializeFaro).toHaveBeenCalledTimes(1);
    const config = initializeFaro.mock.calls[0]?.[0] as {
      url: string;
      app: { name: string };
      sessionTracking: { persistent: boolean };
      instrumentations: { constructor: { name: string }; options?: unknown }[];
    };
    expect(config.url).toBe("https://faro.example.com/collect/k");
    expect(config.app.name).toBe("hsd-web");
    expect(config.sessionTracking.persistent).toBe(false);
    const tracing = config.instrumentations.at(-1)?.options as {
      instrumentationOptions: { propagateTraceHeaderCorsUrls: RegExp[] };
    };
    const [pattern] =
      tracing.instrumentationOptions.propagateTraceHeaderCorsUrls;
    expect(pattern?.test("https://api.example.com/todo")).toBe(true);
    expect(config.instrumentations).toHaveLength(5);
  });
});
