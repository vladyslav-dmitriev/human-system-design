import { describe, expect, it } from "vitest";

import { buildContentSecurityPolicy, createNonce } from "./csp";

const directive = (csp: string, name: string) =>
  csp
    .split("; ")
    .find((d) => d.startsWith(`${name} `))
    ?.split(" ")
    .slice(1);

describe("createNonce", () => {
  it("is base64 of 16 random bytes and differs per call", () => {
    const a = createNonce();
    const b = createNonce();

    expect(atob(a)).toHaveLength(16);
    expect(a).not.toBe(b);
  });
});

describe("buildContentSecurityPolicy", () => {
  it("allows scripts by nonce and strict-dynamic, without unsafe-inline or unsafe-eval", () => {
    const script = directive(
      buildContentSecurityPolicy({ nonce: "abc" }),
      "script-src",
    );

    expect(script).toEqual(
      expect.arrayContaining(["'nonce-abc'", "'strict-dynamic'"]),
    );
    expect(script).not.toContain("'unsafe-inline'");
    expect(script).not.toContain("'unsafe-eval'");
  });

  it("keeps the rest of the production policy", () => {
    const csp = buildContentSecurityPolicy({ nonce: "n" });

    expect(directive(csp, "object-src")).toEqual(["'none'"]);
    expect(directive(csp, "base-uri")).toEqual(["'self'"]);
    expect(directive(csp, "frame-ancestors")).toEqual(["'none'"]);
    expect(directive(csp, "worker-src")).toEqual(["'self'", "blob:"]);
    expect(directive(csp, "connect-src")).not.toContain("ws:");
    expect(directive(csp, "frame-src")).toContain("https://js.stripe.com");
    expect(directive(csp, "report-uri")).toBeUndefined();
  });

  it("adds unsafe-eval and websockets only for next dev", () => {
    const csp = buildContentSecurityPolicy({ nonce: "n", dev: true });

    expect(directive(csp, "script-src")).toContain("'unsafe-eval'");
    expect(directive(csp, "connect-src")).toEqual(
      expect.arrayContaining(["ws:", "wss:"]),
    );
  });

  it("appends report-uri when configured", () => {
    const csp = buildContentSecurityPolicy({
      nonce: "n",
      reportUri: "https://sentry.example/api/1/security/?sentry_key=k",
    });

    expect(
      csp.endsWith(
        "; report-uri https://sentry.example/api/1/security/?sentry_key=k",
      ),
    ).toBe(true);
  });
});
