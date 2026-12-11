import { describe, expect, it } from "vitest";
import type { ErrorEvent } from "@sentry/nextjs";
import {
  SENTRY_DATA_COLLECTION,
  SENTRY_DENY_URLS,
  SENTRY_REPLAY_OPTIONS,
  SENTRY_REPLAY_SAMPLE_RATES,
  grafanaTraceLinks,
  linkOtelTrace,
  scrubEvent,
  scrubRecordingEvent,
  scrubReplayEvent,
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

describe("scrubEvent extra", () => {
  it("удаляет extra: туда SDK кладёт поля брошенного объекта", () => {
    const event = scrubEvent({
      type: undefined,
      extra: { email: "a@b.c" },
    } as ErrorEvent);

    expect(event.extra).toBeUndefined();
  });
});

describe("Session Replay", () => {
  it("пишет только при ошибке и маскирует всё", () => {
    expect(SENTRY_REPLAY_SAMPLE_RATES).toEqual({
      replaysSessionSampleRate: 0,
      replaysOnErrorSampleRate: 1,
    });
    expect(SENTRY_REPLAY_OPTIONS).toMatchObject({
      maskAllText: true,
      maskAllInputs: true,
      blockAllMedia: true,
      networkDetailAllowUrls: [],
    });
  });

  it("убирает query из навигации, запросов и хлебных крошек записи", () => {
    const span = scrubRecordingEvent({
      type: 5,
      timestamp: 1,
      data: {
        tag: "performanceSpan",
        payload: {
          op: "navigation.push",
          description: "https://app.test/en/verify-email?token=secret",
          startTimestamp: 1,
          endTimestamp: 2,
          data: { previous: "https://app.test/en/login?code=secret" },
        },
      },
    } as never) as unknown as {
      data: { payload: { description: string; data: { previous: string } } };
    };

    expect(span.data.payload.description).toBe(
      "https://app.test/en/verify-email",
    );
    expect(span.data.payload.data.previous).toBe("https://app.test/en/login");

    const crumb = scrubRecordingEvent({
      type: 5,
      timestamp: 1,
      data: {
        tag: "breadcrumb",
        payload: {
          category: "navigation",
          data: { from: "/a?x=1", to: "/b#t" },
        },
      },
    } as never) as unknown as {
      data: { payload: { data: Record<string, string> } };
    };

    expect(crumb.data.payload.data).toEqual({ from: "/a", to: "/b" });
  });

  it("убирает query из списка страниц записи", () => {
    const event = scrubReplayEvent({
      type: "replay_event",
      urls: ["https://app.test/en/verify-email?token=secret", "/en/a"],
    } as never) as { urls: string[] };

    expect(event.urls).toEqual(["https://app.test/en/verify-email", "/en/a"]);
  });

  it("не трогает другие события", () => {
    const event = { type: undefined, message: "x" } as never;

    expect(scrubReplayEvent(event)).toBe(event);
  });
});

describe("linkOtelTrace", () => {
  const traceId = "0af7651916cd43dd8448eb211c80319c";
  const spanId = "b7ad6b7169203331";
  const blank = (extra: Partial<ErrorEvent> = {}): ErrorEvent => ({
    type: undefined,
    ...extra,
  });
  const pane = (url: string) =>
    JSON.parse(new URL(url).searchParams.get("panes") ?? "{}").a;

  it("берёт trace_id из OpenTelemetry и добавляет ссылки на Grafana", () => {
    const event = linkOtelTrace(
      blank({
        timestamp: 1_000_000,
        contexts: {
          trace: { trace_id: "f".repeat(32), span_id: "e".repeat(16) },
        },
      }),
      { traceId, spanId },
      "https://example.grafana.net/",
    );

    expect(event.tags).toEqual({ trace_id: traceId });
    expect(event.contexts?.trace).toEqual({
      trace_id: traceId,
      span_id: spanId,
    });

    const links = event.contexts?.grafana as { trace: string; logs: string };

    expect(links.trace.startsWith("https://example.grafana.net/explore?")).toBe(
      true,
    );
    expect(pane(links.trace).queries[0].query).toBe(traceId);
    expect(pane(links.logs).queries[0].expr).toBe(
      `{namespace="app"} |= "${traceId}"`,
    );
  });

  it("без GRAFANA_URL только связывает трейс", () => {
    const event = linkOtelTrace(blank(), { traceId, spanId });

    expect(event.tags?.trace_id).toBe(traceId);
    expect(event.contexts?.grafana).toBeUndefined();
  });

  it("без валидного спана событие не меняется", () => {
    expect(linkOtelTrace(blank(), undefined, "https://g")).toEqual({
      type: undefined,
    });
    expect(
      linkOtelTrace(blank(), { traceId: "0".repeat(32), spanId }, "https://g")
        .tags,
    ).toBeUndefined();
  });

  it("строит окно поиска вокруг времени ошибки", () => {
    const links = grafanaTraceLinks("https://g", traceId, 5_000_000);

    expect(pane(links.trace).range).toEqual({
      from: String(5_000_000 - 3_600_000),
      to: String(5_000_000 + 3_600_000),
    });
  });
});
