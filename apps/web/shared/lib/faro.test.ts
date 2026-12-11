import { afterEach, describe, expect, it, vi } from "vitest";

const { initializeFaro } = vi.hoisted(() => ({ initializeFaro: vi.fn() }));
vi.mock("@grafana/faro-web-sdk", () => ({
  initializeFaro,
  SessionInstrumentation: class SessionInstrumentation {},
  WebVitalsInstrumentation: class WebVitalsInstrumentation {},
}));

import { beforeSend, scrubUrls } from "./faro";

describe("scrubUrls", () => {
  it("убирает query и hash во всех URL записи, остальное не трогает", () => {
    const item = {
      meta: {
        page: { url: "https://app.example.com/en/verify-email?token=secret" },
      },
      payload: {
        context: {
          largestShiftTarget: "div.card",
          lcpUrl: "https://app.example.com/_next/image?url=%2Fhero.png#x",
          note: "what? not a url",
        },
        list: ["/en/reset?token=abc", 42, null],
      },
    };
    expect(scrubUrls(item)).toEqual({
      meta: { page: { url: "https://app.example.com/en/verify-email" } },
      payload: {
        context: {
          largestShiftTarget: "div.card",
          lcpUrl: "https://app.example.com/_next/image",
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

  it("включает только Web Vitals и сессию во вкладке", async () => {
    vi.stubEnv("NEXT_PUBLIC_FARO_URL", "https://faro.example.com/collect/k");
    const { initFaro } = await import("./faro");
    initFaro();

    expect(initializeFaro).toHaveBeenCalledTimes(1);
    const config = initializeFaro.mock.calls[0]?.[0] as {
      url: string;
      app: { name: string };
      sessionTracking: { persistent: boolean };
      instrumentations: object[];
    };
    expect(config.url).toBe("https://faro.example.com/collect/k");
    expect(config.app.name).toBe("hsd-web");
    expect(config.sessionTracking.persistent).toBe(false);
    expect(config.instrumentations.map((i) => i.constructor.name)).toEqual([
      "WebVitalsInstrumentation",
      "SessionInstrumentation",
    ]);
  });
});
