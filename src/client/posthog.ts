/**
 * PostHog replay integration WITHOUT importing posthog-js.
 *
 * The widget reads the host's `window.posthog` singleton (or an injected
 * session-id getter). Replay is best-effort: if there is no recording or no
 * usable session id, replay fields are omitted and the report still sends.
 */

/** Minimal shape of the host's PostHog singleton that we read. */
export type PosthogSingleton = {
  get_session_id?: () => string | null | undefined;
  get_session_replay_url?: (opts?: {
    withTimestamp?: boolean;
  }) => string | null | undefined;
  sessionRecordingStarted?: () => boolean;
  capture?: (event: string, properties?: Record<string, unknown>) => void;
};

declare global {
  interface Window {
    posthog?: PosthogSingleton;
  }
}

function getSingleton(): PosthogSingleton | undefined {
  return typeof window !== "undefined" ? window.posthog : undefined;
}

export type ResolveReplayArgs = {
  posthogProjectId: string | number;
  posthogHost: string;
  /** Injected session-id getter; falls back to the singleton. */
  getSessionId?: () => string | null | undefined;
  /** Current time, injectable for tests. */
  now?: () => number;
};

export type ReplayFields = {
  posthog_session_id: string;
  posthog_replay_url: string;
};

/**
 * Resolve the session id via the injected getter, falling back to the
 * singleton's `get_session_id`.
 */
export function resolveSessionId(
  getSessionId?: () => string | null | undefined,
): string | undefined {
  try {
    const injected = getSessionId?.();
    if (injected) return injected;
  } catch {
    // fall through to singleton
  }
  try {
    const fromSingleton = getSingleton()?.get_session_id?.();
    if (fromSingleton) return fromSingleton;
  } catch {
    // ignore
  }
  return undefined;
}

/**
 * Extract the Unix-ms timestamp embedded in a UUIDv7's first 48 bits.
 * Throws if the value is not a well-formed UUIDv7.
 */
export function uuidV7TimestampMs(sessionId: string): number {
  // 8-4-4-4-12 hex, version nibble must be 7.
  const uuidV7 =
    /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  if (!uuidV7.test(sessionId)) {
    throw new Error("not a uuidv7");
  }
  const hex = sessionId.replace(/-/g, "").slice(0, 12);
  const ms = parseInt(hex, 16);
  if (!Number.isFinite(ms)) {
    throw new Error("bad uuidv7 timestamp");
  }
  return ms;
}

/**
 * Compute the replay offset (seconds) from a UUIDv7 session id. Returns 0 on
 * any missing/malformed/unexpected/non-UUIDv7 value or a nonsensical delta.
 */
export function computeOffsetSeconds(
  sessionId: string,
  nowMs: number,
): number {
  try {
    const startMs = uuidV7TimestampMs(sessionId);
    const delta = Math.floor((nowMs - startMs) / 1000);
    if (!Number.isFinite(delta) || delta < 0) return 0;
    return delta;
  } catch {
    return 0;
  }
}

/**
 * Resolve replay fields. Returns `undefined` (omit replay) when recording is
 * off or there is no usable session id. Otherwise prefers the SDK-generated
 * URL and falls back to a hand-built URL with a try/catch-guarded offset.
 */
export function resolveReplayFields(
  args: ResolveReplayArgs,
): ReplayFields | undefined {
  const singleton = getSingleton();

  // If the singleton explicitly reports recording is not started, omit.
  try {
    if (singleton?.sessionRecordingStarted?.() === false) {
      return undefined;
    }
  } catch {
    // If the check throws, continue and rely on session-id availability.
  }

  const sessionId = resolveSessionId(args.getSessionId);
  if (!sessionId) return undefined;

  // Prefer the SDK-generated URL: it handles ui_host / reverse-proxy.
  try {
    const sdkUrl = singleton?.get_session_replay_url?.({ withTimestamp: true });
    if (sdkUrl) {
      return { posthog_session_id: sessionId, posthog_replay_url: sdkUrl };
    }
  } catch {
    // fall through to hand-built URL
  }

  const nowMs = args.now ? args.now() : Date.now();
  const offset = computeOffsetSeconds(sessionId, nowMs);
  const host = args.posthogHost.replace(/\/+$/, "");
  const url = `${host}/project/${args.posthogProjectId}/replay/${sessionId}?t=${offset}`;
  return { posthog_session_id: sessionId, posthog_replay_url: url };
}

/** Fire the default analytics event with severity only. Never sends title. */
export function captureBugReported(severity: string): void {
  try {
    getSingleton()?.capture?.("bug_reported", { severity });
  } catch {
    // analytics must never block a report
  }
}
