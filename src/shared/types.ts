/**
 * Shared types and validation constants for @relay-build/bug-reporter.
 *
 * This module is client-agnostic. It must never contain a client name, a
 * PostHog project id, a feature-flag name, a project label, an ingest URL, or
 * an account id. Every client-specific value is supplied by the host at
 * install time.
 */

/** Bug severity levels. Exactly these three values are accepted. */
export type Severity = "P0" | "P1" | "P2";

export const SEVERITIES: readonly Severity[] = ["P0", "P1", "P2"] as const;

export function isSeverity(value: unknown): value is Severity {
  return value === "P0" || value === "P1" || value === "P2";
}

/**
 * Shared validation constants used by both the client component and the server
 * route factory. Kept in one place so both hops enforce the same caps.
 */
export const LIMITS = {
  /**
   * Hard cap on the raw incoming request body read by the server before any
   * multipart parsing. Kept comfortably under the ~4.5 MB Vercel serverless
   * body limit on each hop.
   */
  RAW_REQUEST_MAX_BYTES: 4_500_000,

  /**
   * Conservative client-side budget for the sum of attachment bytes, leaving
   * headroom for text fields and multipart framing under the raw cap above.
   */
  ATTACHMENT_BUDGET_BYTES: 4_000_000,

  /** Maximum number of manual image attachments. */
  MAX_FILES: 5,

  /** Maximum edge, in pixels, for a downscaled attachment. */
  MAX_IMAGE_EDGE_PX: 1600,

  /** Initial JPEG quality; reduced iteratively to stay within budget. */
  INITIAL_JPEG_QUALITY: 0.8,

  /** Bounded field lengths for the text inputs. */
  MAX_TITLE_LEN: 300,
  MAX_DETAILS_LEN: 20_000,
  MAX_PAGE_URL_LEN: 2_000,
  MAX_PROJECT_LEN: 200,
  MAX_STAKEHOLDER_LEN: 300,
  MAX_SUBMITTER_EMAIL_LEN: 320,
  MAX_SESSION_ID_LEN: 200,
  MAX_REPLAY_URL_LEN: 2_000,
  MAX_IDEMPOTENCY_KEY_LEN: 200,

  /** Per-file attachment cap. */
  MAX_FILE_BYTES: 4_000_000,
} as const;

/** Accepted attachment MIME types (manual image attachments only). */
export const ALLOWED_IMAGE_MIME = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
] as const;

export function isAllowedImageMime(mime: string): boolean {
  return (ALLOWED_IMAGE_MIME as readonly string[]).includes(mime);
}

/**
 * Conservative plausibility check for an email used as the stable submitter
 * key. Deliberately lenient (one `@`, a dot in the domain, no spaces) — real
 * validation of a login identity happens upstream; this only rejects garbage.
 */
export function isPlausibleEmail(value: string): boolean {
  if (value.length > LIMITS.MAX_SUBMITTER_EMAIL_LEN) return false;
  return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value);
}

/** Normalize an email to a stable key: trimmed + lower-cased. */
export function normalizeEmail(value: string): string {
  return value.trim().toLowerCase();
}

/**
 * A resolved reporter identity. `email` is the stable, unique join key Base
 * Camp dedupes/links on (`submitter_email`); `name` is an optional display
 * name Base Camp may enrich or override from the email.
 */
export type ReporterIdentity = { email: string; name?: string };

/** The success payload returned by the Base Camp ingest endpoint (§2). */
export type IngestSuccess = {
  id: string;
  /** Internal-only Base Camp URL. The client intentionally ignores this. */
  url?: string;
};

/** Field names on the outbound multipart request (frozen contract, §2). */
export const FIELD = {
  TITLE: "title",
  DETAILS: "details",
  SEVERITY: "severity",
  STAKEHOLDER: "stakeholder",
  SUBMITTER_EMAIL: "submitter_email",
  REPLAY_URL: "posthog_replay_url",
  SESSION_ID: "posthog_session_id",
  IDEMPOTENCY_KEY: "idempotency_key",
  PAGE_URL: "page_url",
  PROJECT: "project",
  FILES: "files",
} as const;

/** Header carrying the ingest key on the server-to-server hop (§2, §5). */
export const INGEST_KEY_HEADER = "x-bug-ingest-key";
