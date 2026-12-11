import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { isJsonLogFormat, toJsonLine } from "./json-console";

const span = {
  traceId: "4bf92f3577b34da6a3ce929d0e0e4736",
  spanId: "00f067aa0ba902b7",
  traceFlags: 1,
};

describe("toJsonLine", () => {
  it("пишет запись pino с trace_id внутри трейса", () => {
    const line = toJsonLine("info", ["user %s", "created", { id: 1 }], span, 1);
    expect(line.endsWith("\n")).toBe(true);
    expect(JSON.parse(line)).toEqual({
      level: 30,
      time: 1,
      msg: "user created { id: 1 }",
      trace_id: span.traceId,
      span_id: span.spanId,
      trace_flags: "01",
    });
  });

  it("без трейса полей трейса нет", () => {
    expect(JSON.parse(toJsonLine("warn", ["x"], undefined, 1))).toEqual({
      level: 40,
      time: 1,
      msg: "x",
    });
  });

  it("ошибка со стеком одной строкой, без цветовых кодов", () => {
    const error = new Error("boom");
    const line = toJsonLine("error", ["\u001b[31m⨯\u001b[39m", error], span, 1);
    expect(line.trimEnd().includes("\n")).toBe(false);
    const { level, msg } = JSON.parse(line) as { level: number; msg: string };
    expect(level).toBe(50);
    expect(msg).toMatch(/^⨯ Error: boom\n {4}at /);
  });
});

describe("isJsonLogFormat", () => {
  it.each([
    ["json", true],
    [" JSON ", true],
    ["text", false],
    [undefined, false],
  ])("LOG_FORMAT=%s -> %s", (value, expected) => {
    expect(isJsonLogFormat({ LOG_FORMAT: value })).toBe(expected);
  });
});

describe("installJsonConsole", () => {
  const original = { ...console };

  beforeEach(() => vi.resetModules());
  afterEach(() => Object.assign(console, original));

  it("перенаправляет console.* в JSON: warn и error в stderr", async () => {
    const { installJsonConsole } = await import("./json-console");
    const stdout = { write: vi.fn() };
    const stderr = { write: vi.fn() };
    installJsonConsole({
      stdout,
      stderr,
      getSpanContext: () => span,
      now: () => 1,
    });

    console.log("hello");
    console.error("bad");

    expect(JSON.parse(String(stdout.write.mock.calls[0]?.[0]))).toMatchObject({
      level: 30,
      msg: "hello",
      trace_id: span.traceId,
    });
    expect(JSON.parse(String(stderr.write.mock.calls[0]?.[0]))).toMatchObject({
      level: 50,
      msg: "bad",
    });
  });

  it("сбой записи не бросает исключение", async () => {
    const { installJsonConsole } = await import("./json-console");
    installJsonConsole({
      stdout: {
        write: () => {
          throw new Error("EPIPE");
        },
      },
    });
    expect(() => console.log("x")).not.toThrow();
  });
});
