/**
 * Next.js route factory. Returns a `{ POST }` handler that validates an
 * incoming bug report, stamps a trusted reporter, and forwards it to the
 * Base Camp ingest endpoint via the pure transport.
 *
 * The factory is client-agnostic: the host passes its own ingest URL, key, and
 * reporter resolver. No client value is baked in.
 */
/**
 * Resolve the trusted reporter display name from the request (typically from
 * the host's session). Return `null`/`undefined` when no authenticated
 * reporter can be identified — the route then answers `401`.
 */
type GetReporter = (request: Request) => string | null | undefined | Promise<string | null | undefined>;
type CreateBugReportRouteConfig = {
    ingestUrl: string;
    ingestKey: string;
    getReporter?: GetReporter;
    /** Override the upstream timeout (ms). Mainly for tests. */
    timeoutMs?: number;
    /** Injectable fetch for tests. */
    fetchImpl?: typeof fetch;
};
type BugReportRoute = {
    POST: (request: Request) => Promise<Response>;
};
declare function createBugReportRoute(config: CreateBugReportRouteConfig): BugReportRoute;

/**
 * Shared types and validation constants for @relay-build/bug-reporter.
 *
 * This module is client-agnostic. It must never contain a client name, a
 * PostHog project id, a feature-flag name, a project label, an ingest URL, or
 * an account id. Every client-specific value is supplied by the host at
 * install time.
 */
/** Bug severity levels. Exactly these three values are accepted. */
type Severity = "P0" | "P1" | "P2";
declare const SEVERITIES: readonly Severity[];
declare function isSeverity(value: unknown): value is Severity;
/**
 * Shared validation constants used by both the client component and the server
 * route factory. Kept in one place so both hops enforce the same caps.
 */
declare const LIMITS: {
    /**
     * Hard cap on the raw incoming request body read by the server before any
     * multipart parsing. Kept comfortably under the ~4.5 MB Vercel serverless
     * body limit on each hop.
     */
    readonly RAW_REQUEST_MAX_BYTES: 4500000;
    /**
     * Conservative client-side budget for the sum of attachment bytes, leaving
     * headroom for text fields and multipart framing under the raw cap above.
     */
    readonly ATTACHMENT_BUDGET_BYTES: 4000000;
    /** Maximum number of manual image attachments. */
    readonly MAX_FILES: 5;
    /** Maximum edge, in pixels, for a downscaled attachment. */
    readonly MAX_IMAGE_EDGE_PX: 1600;
    /** Initial JPEG quality; reduced iteratively to stay within budget. */
    readonly INITIAL_JPEG_QUALITY: 0.8;
    /** Bounded field lengths for the text inputs. */
    readonly MAX_TITLE_LEN: 300;
    readonly MAX_DETAILS_LEN: 20000;
    readonly MAX_PAGE_URL_LEN: 2000;
    readonly MAX_PROJECT_LEN: 200;
    readonly MAX_STAKEHOLDER_LEN: 300;
    readonly MAX_SESSION_ID_LEN: 200;
    readonly MAX_REPLAY_URL_LEN: 2000;
    readonly MAX_IDEMPOTENCY_KEY_LEN: 200;
    /** Per-file attachment cap. */
    readonly MAX_FILE_BYTES: 4000000;
};
/** Accepted attachment MIME types (manual image attachments only). */
declare const ALLOWED_IMAGE_MIME: readonly ["image/jpeg", "image/png", "image/webp", "image/gif"];
declare function isAllowedImageMime(mime: string): boolean;
/** The success payload returned by the Base Camp ingest endpoint (§2). */
type IngestSuccess = {
    id: string;
    /** Internal-only Base Camp URL. The client intentionally ignores this. */
    url?: string;
};
/** Field names on the outbound multipart request (frozen contract, §2). */
declare const FIELD: {
    readonly TITLE: "title";
    readonly DETAILS: "details";
    readonly SEVERITY: "severity";
    readonly STAKEHOLDER: "stakeholder";
    readonly REPLAY_URL: "posthog_replay_url";
    readonly SESSION_ID: "posthog_session_id";
    readonly IDEMPOTENCY_KEY: "idempotency_key";
    readonly PAGE_URL: "page_url";
    readonly PROJECT: "project";
    readonly FILES: "files";
};
/** Header carrying the ingest key on the server-to-server hop (§2, §5). */
declare const INGEST_KEY_HEADER = "x-bug-ingest-key";

/**
 * Pure server-to-server transport to the Base Camp ingest endpoint.
 *
 * The ingest key is an explicit argument — this module never reads an
 * environment variable. `fetch` builds the multipart boundary from the
 * FormData. Upstream 400/401/413 pass through; timeout maps to 504; network
 * failure, bad JSON, bad success shape, and unexpected upstream statuses map
 * to safe 502. Never logs payloads, files, reporter fields, URLs, or the key.
 */

type ForwardArgs = {
    ingestUrl: string;
    ingestKey: string;
    form: FormData;
    timeoutMs?: number;
    /** Injectable for tests; defaults to global fetch. */
    fetchImpl?: typeof fetch;
};
/**
 * Forward validated FormData to the ingest endpoint. Returns the upstream
 * `{ id, url }` on success. Throws {@link TransportError} with a client-safe
 * status on any failure.
 */
declare function forwardToIngest(args: ForwardArgs): Promise<IngestSuccess>;

/**
 * Server-side validation for the incoming bug report. Produces a set of
 * validated, trusted values from which the outbound FormData is rebuilt.
 * Unknown fields are dropped by construction: we only read the fields we know.
 */

type ValidatedReport = {
    title: string;
    details: string;
    severity: Severity;
    idempotencyKey: string;
    /** Reporter display name from the client (fallback only; may be overwritten). */
    clientStakeholder: string;
    pageUrl?: string;
    project?: string;
    posthogSessionId?: string;
    posthogReplayUrl?: string;
    files: File[];
};
/**
 * Parse and validate the multipart FormData. Enforces field presence, bounded
 * lengths, severity, image MIME + per-file + aggregate size caps, and replay
 * consistency. Throws {@link ValidationError} on the first failure.
 */
declare function validateReport(form: FormData): ValidatedReport;
/**
 * Rebuild the outbound FormData from validated values only. Drops unknown
 * fields, appends optional values only when present, and guarantees the
 * trusted stakeholder value.
 */
declare function buildOutboundForm(report: ValidatedReport, trustedStakeholder: string): FormData;

/** A validation failure the route maps directly to a status + safe message. */
declare class ValidationError extends Error {
    readonly status: number;
    constructor(status: number, message: string);
}
/** A failure that occurred while talking to the upstream ingest endpoint. */
declare class TransportError extends Error {
    readonly status: number;
    constructor(status: number, message: string);
}

export { ALLOWED_IMAGE_MIME, type BugReportRoute, type CreateBugReportRouteConfig, FIELD, type ForwardArgs, type GetReporter, INGEST_KEY_HEADER, type IngestSuccess, LIMITS, SEVERITIES, type Severity, TransportError, type ValidatedReport, ValidationError, buildOutboundForm, createBugReportRoute, forwardToIngest, isAllowedImageMime, isSeverity, validateReport };
