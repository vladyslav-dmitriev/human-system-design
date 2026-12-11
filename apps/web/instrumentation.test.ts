import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const registerOTel = vi.fn();
vi.mock("@vercel/otel", () => ({ registerOTel }));

const sentryServerInit = vi.fn();
vi.mock("./sentry.server.config", () => {
  sentryServerInit();

  return {};
});

const ENV_KEYS = [
  "NEXT_RUNTIME",
  "OTEL_EXPORTER_OTLP_ENDPOINT",
  "OTEL_SDK_DISABLED",
  "OTEL_SERVICE_NAME",
  "NEXT_PUBLIC_API_SERVER_URL",
  "NEXT_PUBLIC_SENTRY_DSN",
] as const;

describe("instrumentation register()", () => {
  const saved: Record<string, string | undefined> = {};

  beforeEach(() => {
    registerOTel.mockClear();
    sentryServerInit.mockClear();
    vi.resetModules();
    for (const key of ENV_KEYS) {
      saved[key] = process.env[key];
      delete process.env[key];
    }
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });

  it("ничего не делает без OTEL_EXPORTER_OTLP_ENDPOINT", async () => {
    process.env.NEXT_RUNTIME = "nodejs";
    const { register } = await import("./instrumentation");
    await register();
    expect(registerOTel).not.toHaveBeenCalled();
  });

  it("ничего не делает при пустом endpoint", async () => {
    process.env.NEXT_RUNTIME = "nodejs";
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "";
    const { register } = await import("./instrumentation");
    await register();
    expect(registerOTel).not.toHaveBeenCalled();
  });

  it.each(["edge", undefined])(
    "ничего не делает вне nodejs (NEXT_RUNTIME=%s)",
    async (runtime) => {
      if (runtime) process.env.NEXT_RUNTIME = runtime;
      process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "http://localhost:4318";
      const { register } = await import("./instrumentation");
      await register();
      expect(registerOTel).not.toHaveBeenCalled();
    },
  );

  it("ничего не делает при OTEL_SDK_DISABLED=true", async () => {
    process.env.NEXT_RUNTIME = "nodejs";
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "http://localhost:4318";
    process.env.OTEL_SDK_DISABLED = "true";
    const { register } = await import("./instrumentation");
    await register();
    expect(registerOTel).not.toHaveBeenCalled();
  });

  it("регистрирует OTel в nodejs с endpoint: имя по умолчанию и propagate для API", async () => {
    process.env.NEXT_RUNTIME = "nodejs";
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "http://localhost:4318";
    process.env.NEXT_PUBLIC_API_SERVER_URL = "http://api:3001";
    const { register } = await import("./instrumentation");
    await register();
    expect(registerOTel).toHaveBeenCalledTimes(1);
    expect(registerOTel).toHaveBeenCalledWith({
      serviceName: "hsd-web",
      instrumentationConfig: {
        fetch: { propagateContextUrls: ["http://api:3001"] },
      },
    });
  });

  it("берёт serviceName из OTEL_SERVICE_NAME", async () => {
    process.env.NEXT_RUNTIME = "nodejs";
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "http://localhost:4318";
    process.env.OTEL_SERVICE_NAME = "custom-web";
    const { register } = await import("./instrumentation");
    await register();
    expect(registerOTel).toHaveBeenCalledWith(
      expect.objectContaining({ serviceName: "custom-web" }),
    );
  });
  describe("Sentry", () => {
    it("не загружает конфиг Sentry без DSN", async () => {
      process.env.NEXT_RUNTIME = "nodejs";
      const { register } = await import("./instrumentation");
      await register();
      expect(sentryServerInit).not.toHaveBeenCalled();
    });

    it("загружает конфиг Sentry в nodejs с DSN, даже без OTel endpoint", async () => {
      process.env.NEXT_RUNTIME = "nodejs";
      process.env.NEXT_PUBLIC_SENTRY_DSN =
        "https://key@o1.ingest.de.sentry.io/1";
      const { register } = await import("./instrumentation");
      await register();
      expect(sentryServerInit).toHaveBeenCalledTimes(1);
      expect(registerOTel).not.toHaveBeenCalled();
    });

    it("не загружает конфиг Sentry вне nodejs", async () => {
      process.env.NEXT_RUNTIME = "edge";
      process.env.NEXT_PUBLIC_SENTRY_DSN =
        "https://key@o1.ingest.de.sentry.io/1";
      const { register } = await import("./instrumentation");
      await register();
      expect(sentryServerInit).not.toHaveBeenCalled();
    });

    it("экспортирует onRequestError для ошибок сервера", async () => {
      const mod = await import("./instrumentation");
      expect(typeof mod.onRequestError).toBe("function");
    });
  });
});
