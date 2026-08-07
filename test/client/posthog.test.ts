import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  resolveSessionId,
  uuidV7TimestampMs,
  computeOffsetSeconds,
  resolveReplayFields,
  captureBugReported,
} from "../../src/client/posthog.js";

// A valid UUIDv7 whose first 48 bits encode a known ms timestamp.
// 0x0192a4d1a000 = 1_728_000_000_000 ms.
const V7 = "0192a4d1-a000-7abc-8def-0123456789ab";
const V7_MS = 0x0192a4d1a000;

afterEach(() => {
  delete (window as { posthog?: unknown }).posthog;
  vi.restoreAllMocks();
});

describe("resolveSessionId", () => {
  it("prefers the injected getter", () => {
    (window as any).posthog = { get_session_id: () => "singleton-id" };
    expect(resolveSessionId(() => "injected-id")).toBe("injected-id");
  });

  it("falls back to the singleton when the getter returns nothing", () => {
    (window as any).posthog = { get_session_id: () => "singleton-id" };
    expect(resolveSessionId(() => null)).toBe("singleton-id");
  });

  it("returns undefined when neither is available", () => {
    expect(resolveSessionId(() => undefined)).toBeUndefined();
  });
});

describe("uuidV7TimestampMs", () => {
  it("extracts the embedded ms timestamp", () => {
    expect(uuidV7TimestampMs(V7)).toBe(V7_MS);
  });
  it("throws on a non-uuidv7 value", () => {
    expect(() => uuidV7TimestampMs("not-a-uuid")).toThrow();
    // v4 UUID (version nibble 4) must be rejected.
    expect(() =>
      uuidV7TimestampMs("0192a4d1-a000-4abc-8def-0123456789ab"),
    ).toThrow();
  });
});

describe("computeOffsetSeconds", () => {
  it("computes a positive offset for a valid uuidv7", () => {
    const offset = computeOffsetSeconds(V7, V7_MS + 30_000);
    expect(offset).toBe(30);
  });
  it("returns 0 for a malformed session id", () => {
    expect(computeOffsetSeconds("garbage", Date.now())).toBe(0);
  });
  it("returns 0 for a negative delta", () => {
    expect(computeOffsetSeconds(V7, V7_MS - 5000)).toBe(0);
  });
});

describe("resolveReplayFields", () => {
  it("prefers the SDK-generated URL", () => {
    (window as any).posthog = {
      get_session_id: () => V7,
      get_session_replay_url: (opts: { withTimestamp?: boolean }) => {
        expect(opts.withTimestamp).toBe(true);
        return "https://sdk.example/replay/xyz?t=42";
      },
    };
    const fields = resolveReplayFields({
      posthogProjectId: 111,
      posthogHost: "https://us.posthog.com",
    });
    expect(fields?.posthog_replay_url).toBe("https://sdk.example/replay/xyz?t=42");
    expect(fields?.posthog_session_id).toBe(V7);
  });

  it("hand-builds a URL for a valid uuidv7 when the SDK URL is empty", () => {
    (window as any).posthog = {
      get_session_id: () => V7,
      get_session_replay_url: () => "",
    };
    const fields = resolveReplayFields({
      posthogProjectId: 111,
      posthogHost: "https://us.posthog.com/",
      now: () => V7_MS + 12_000,
    });
    expect(fields?.posthog_replay_url).toBe(
      `https://us.posthog.com/project/111/replay/${V7}?t=12`,
    );
  });

  it("uses t=0 for a malformed session id via the hand-built path", () => {
    (window as any).posthog = {
      get_session_id: () => "malformed-session",
      get_session_replay_url: () => "",
    };
    const fields = resolveReplayFields({
      posthogProjectId: 111,
      posthogHost: "https://us.posthog.com",
    });
    expect(fields?.posthog_replay_url).toContain("?t=0");
  });

  it("omits replay when recording is not started", () => {
    (window as any).posthog = {
      get_session_id: () => V7,
      sessionRecordingStarted: () => false,
    };
    expect(
      resolveReplayFields({ posthogProjectId: 1, posthogHost: "h" }),
    ).toBeUndefined();
  });

  it("omits replay when there is no usable session id", () => {
    (window as any).posthog = { get_session_id: () => null };
    expect(
      resolveReplayFields({ posthogProjectId: 1, posthogHost: "h" }),
    ).toBeUndefined();
  });
});

describe("captureBugReported", () => {
  it("captures bug_reported with severity only", () => {
    const capture = vi.fn();
    (window as any).posthog = { capture };
    captureBugReported("P0");
    expect(capture).toHaveBeenCalledWith("bug_reported", { severity: "P0" });
    const props = capture.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(Object.keys(props)).toEqual(["severity"]);
  });

  it("never throws when posthog is absent", () => {
    expect(() => captureBugReported("P1")).not.toThrow();
  });
});
