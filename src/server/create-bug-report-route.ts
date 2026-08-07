/**
 * Next.js route factory. Returns a `{ POST }` handler that validates an
 * incoming bug report, stamps a trusted reporter, and forwards it to the
 * Base Camp ingest endpoint via the pure transport.
 *
 * The factory is client-agnostic: the host passes its own ingest URL, key, and
 * reporter resolver. No client value is baked in.
 */

import { LIMITS } from "../shared/types.js";
import { jsonError, TransportError, ValidationError } from "./errors.js";
import { forwardToIngest } from "./transport.js";
import { buildOutboundForm, validateReport } from "./validation.js";

/**
 * Resolve the trusted reporter display name from the request (typically from
 * the host's session). Return `null`/`undefined` when no authenticated
 * reporter can be identified — the route then answers `401`.
 */
export type GetReporter = (
  request: Request,
) =>
  | string
  | null
  | undefined
  | Promise<string | null | undefined>;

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
      // fall back to the client-supplied name (already warned above).
      let trustedStakeholder = report.clientStakeholder;
      if (getReporter) {
        const resolved = await getReporter(request);
        if (resolved == null || resolved.trim().length === 0) {
          return jsonError(401, "unauthenticated");
        }
        trustedStakeholder = resolved.slice(0, LIMITS.MAX_STAKEHOLDER_LEN);
      }

      const outbound = buildOutboundForm(report, trustedStakeholder);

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
