/**
 * Next.js route factory. Returns a `{ POST }` handler that validates an
 * incoming bug report, stamps a trusted reporter, and forwards it to the
 * Base Camp ingest endpoint via the pure transport.
 *
 * The factory is client-agnostic: the host passes its own ingest URL, key, and
 * reporter resolver. No client value is baked in.
 */

import {
  LIMITS,
  normalizeEmail,
  type ReporterIdentity,
} from "../shared/types.js";
import { jsonError, TransportError, ValidationError } from "./errors.js";
import { forwardToIngest } from "./transport.js";
import { buildOutboundForm, validateReport } from "./validation.js";

/**
 * Resolve the trusted reporter from the request (typically from the host's
 * session). Return:
 *  - a `ReporterIdentity` (`{ email, name? }`) — preferred: `email` is the
 *    stable key stamped as `submitter_email`;
 *  - a bare `string` — legacy: treated as the display name only (no email);
 *  - `null`/`undefined` — no authenticated reporter, the route answers `401`.
 */
export type GetReporter = (
  request: Request,
) =>
  | string
  | ReporterIdentity
  | null
  | undefined
  | Promise<string | ReporterIdentity | null | undefined>;

type NormalizedReporter = { name?: string; email?: string };

/** Normalize a getReporter result to trimmed name/email, or null if empty. */
function normalizeReporter(
  resolved: string | ReporterIdentity | null | undefined,
): NormalizedReporter | null {
  if (resolved == null) return null;
  if (typeof resolved === "string") {
    const name = resolved.trim();
    return name.length > 0 ? { name } : null;
  }
  const email = resolved.email ? normalizeEmail(resolved.email) : "";
  const name = resolved.name ? resolved.name.trim() : "";
  if (email.length === 0 && name.length === 0) return null;
  return {
    email: email.length > 0 ? email : undefined,
    name: name.length > 0 ? name : undefined,
  };
}

export type CreateBugReportRouteConfig = {
  ingestUrl: string;
  ingestKey: string;
  getReporter?: GetReporter;
  /** Override the upstream timeout (ms). Mainly for tests. */
  timeoutMs?: number;
  /** Injectable fetch for tests. */
  fetchImpl?: typeof fetch;
};

export type BugReportRoute = {
  POST: (request: Request) => Promise<Response>;
};

function isProduction(): boolean {
  return (
    typeof process !== "undefined" && process.env?.NODE_ENV === "production"
  );
}

/**
 * Read the raw body with an exact byte cap before multipart parsing. Returns
 * a Request reconstructed from the buffered bytes so downstream `formData()`
 * still works. Throws {@link ValidationError} 413 when oversized.
 */
async function readCappedBody(request: Request): Promise<Request> {
  const buf = await request.arrayBuffer();
  if (buf.byteLength > LIMITS.RAW_REQUEST_MAX_BYTES) {
    throw new ValidationError(413, "request body too large");
  }
  return new Request(request.url, {
    method: request.method,
    headers: request.headers,
    body: buf,
  });
}

export function createBugReportRoute(
  config: CreateBugReportRouteConfig,
): BugReportRoute {
  const { ingestUrl, ingestKey, getReporter, timeoutMs, fetchImpl } = config;

  // Warn once per factory instance when getReporter is omitted. The warning
  // never includes request or reporter data.
  let warnedMissingReporter = false;
  function warnMissingReporterOnce(): void {
    if (getReporter || warnedMissingReporter) return;
    warnedMissingReporter = true;
    if (isProduction()) {
      console.warn(
        "[bug-reporter] getReporter is not configured: the reporter " +
          "(stakeholder) is client-controlled and NOT server-verified.",
      );
    } else {
      console.warn(
        "[bug-reporter] getReporter is not configured: the reporter " +
          "(stakeholder) is client-controlled and NOT server-verified. " +
          "Configure getReporter in createBugReportRoute({ getReporter }) to " +
          "stamp a trusted reporter from your authenticated session.",
      );
    }
  }

  async function POST(request: Request): Promise<Response> {
    warnMissingReporterOnce();

    try {
      const contentType = request.headers.get("content-type") ?? "";
      if (!contentType.toLowerCase().includes("multipart/form-data")) {
        return jsonError(400, "content-type must be multipart/form-data");
      }

      const capped = await readCappedBody(request);

      let form: FormData;
      try {
        form = await capped.formData();
      } catch {
        return jsonError(400, "malformed multipart body");
      }

      const report = validateReport(form);

      // Resolve trusted reporter. If getReporter is set and cannot identify a
      // reporter, the request is unauthenticated -> 401. Without getReporter,
      // fall back to the client-supplied name/email (already warned above).
      //
      // The submitter email is the stable key: prefer the trusted value from
      // getReporter; otherwise fall back to the validated client email (degrade
      // path). Omitted entirely when neither is available.
      let trustedStakeholder = report.clientStakeholder;
      let submitterEmail = report.clientSubmitterEmail;
      if (getReporter) {
        const norm = normalizeReporter(await getReporter(request));
        if (!norm) {
          return jsonError(401, "unauthenticated");
        }
        if (norm.name) {
          trustedStakeholder = norm.name.slice(0, LIMITS.MAX_STAKEHOLDER_LEN);
        }
        if (norm.email) {
          submitterEmail = norm.email.slice(0, LIMITS.MAX_SUBMITTER_EMAIL_LEN);
        }
      }

      const outbound = buildOutboundForm(
        report,
        trustedStakeholder,
        submitterEmail,
      );

      const result = await forwardToIngest({
        ingestUrl,
        ingestKey,
        form: outbound,
        timeoutMs,
        fetchImpl,
      });

      // Return only the id/url shape; the client ignores url.
      return new Response(JSON.stringify({ id: result.id, url: result.url }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    } catch (err) {
      if (err instanceof ValidationError) {
        return jsonError(err.status, err.message);
      }
      if (err instanceof TransportError) {
        return jsonError(err.status, err.message);
      }
      // Never leak internals.
      return jsonError(500, "internal error");
    }
  }

  return { POST };
}
