import { describe, it, expect } from "vitest";
import {
  buildDetailsWithContext,
  captureDiagnosticContext,
} from "../../src/client/context.js";

describe("diagnostic context", () => {
  it("appends a single clearly delimited block", () => {
    const ctx = {
      viewport: "1440x900",
      userAgent: "UA/1.0",
      appVersion: "1.2.3",
      clientTimestamp: "2026-08-07T00:00:00.000Z",
    };
    const out = buildDetailsWithContext("user text", ctx);
    expect(out).toContain("user text");
    expect(out).toContain("--- bug reporter context ---");
    expect(out).toContain("--- end bug reporter context ---");
    expect(out).toContain("viewport: 1440x900");
    expect(out).toContain("app version: 1.2.3");
    // Exactly one block.
    expect(out.match(/--- bug reporter context ---/g)?.length).toBe(1);
  });

  it("omits the app-version line when absent", () => {
    const out = buildDetailsWithContext("u", {
      viewport: "800x600",
      userAgent: "UA",
      clientTimestamp: "2026-08-07T00:00:00.000Z",
    });
    expect(out).not.toContain("app version:");
  });

  it("never duplicates the block when built from original details on retry", () => {
    const ctx = {
      viewport: "800x600",
      userAgent: "UA",
      clientTimestamp: "2026-08-07T00:00:00.000Z",
    };
    const first = buildDetailsWithContext("original", ctx);
    // Second attempt must be built from the ORIGINAL details, not `first`.
    const second = buildDetailsWithContext("original", ctx);
    expect(second.match(/--- bug reporter context ---/g)?.length).toBe(1);
    expect(second).toBe(first);
  });

  it("captures viewport, user agent, and ISO timestamp", () => {
    const ctx = captureDiagnosticContext("9.9.9", new Date("2026-08-07T12:00:00Z"));
    expect(ctx.viewport).toMatch(/^\d+x\d+$/);
    expect(ctx.clientTimestamp).toBe("2026-08-07T12:00:00.000Z");
    expect(ctx.appVersion).toBe("9.9.9");
  });
});
