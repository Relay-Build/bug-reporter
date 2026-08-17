'use strict';

// src/shared/types.ts
var SEVERITIES = ["P0", "P1", "P2"];
function isSeverity(value) {
  return value === "P0" || value === "P1" || value === "P2";
}
var LIMITS = {
  /**
   * Hard cap on the raw incoming request body read by the server before any
   * multipart parsing. Kept comfortably under the ~4.5 MB Vercel serverless
   * body limit on each hop.
   */
  RAW_REQUEST_MAX_BYTES: 45e5,
  /**
   * Conservative client-side budget for the sum of attachment bytes, leaving
   * headroom for text fields and multipart framing under the raw cap above.
   */
  ATTACHMENT_BUDGET_BYTES: 4e6,
  /** Maximum number of manual image attachments. */
  MAX_FILES: 5,
  /** Maximum edge, in pixels, for a downscaled attachment. */
  MAX_IMAGE_EDGE_PX: 1600,
  /** Initial JPEG quality; reduced iteratively to stay within budget. */
  INITIAL_JPEG_QUALITY: 0.8,
  /** Bounded field lengths for the text inputs. */
  MAX_TITLE_LEN: 300,
  MAX_DETAILS_LEN: 2e4,
  MAX_PAGE_URL_LEN: 2e3,
  MAX_PROJECT_LEN: 200,
  MAX_STAKEHOLDER_LEN: 300,
  MAX_SUBMITTER_EMAIL_LEN: 320,
  MAX_SESSION_ID_LEN: 200,
  MAX_REPLAY_URL_LEN: 2e3,
  MAX_IDEMPOTENCY_KEY_LEN: 200,
  /** Per-file attachment cap. */
  MAX_FILE_BYTES: 4e6
};
var ALLOWED_IMAGE_MIME = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif"
];
function isAllowedImageMime(mime) {
  return ALLOWED_IMAGE_MIME.includes(mime);
}
function isPlausibleEmail(value) {
  if (value.length > LIMITS.MAX_SUBMITTER_EMAIL_LEN) return false;
  return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value);
}
function normalizeEmail(value) {
  return value.trim().toLowerCase();
}
var FIELD = {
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
  FILES: "files"
};
var INGEST_KEY_HEADER = "x-bug-ingest-key";

// src/server/errors.ts
function jsonError(status, message) {
  const body = { error: message };
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" }
  });
}
var ValidationError = class extends Error {
  status;
  constructor(status, message) {
    super(message);
    this.name = "ValidationError";
    this.status = status;
  }
};
var TransportError = class extends Error {
  status;
  constructor(status, message) {
    super(message);
    this.name = "TransportError";
    this.status = status;
  }
};

// src/server/transport.ts
var DEFAULT_TIMEOUT_MS = 15e3;
function isIngestSuccess(value) {
  return typeof value === "object" && value !== null && typeof value.id === "string" && (value.url === void 0 || typeof value.url === "string");
}
async function forwardToIngest(args) {
  const {
    ingestUrl,
    ingestKey,
    form,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    fetchImpl = fetch
  } = args;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response;
  try {
    response = await fetchImpl(ingestUrl, {
      method: "POST",
      headers: { [INGEST_KEY_HEADER]: ingestKey },
      body: form,
      signal: controller.signal
    });
  } catch (err) {
    if (err instanceof Error && err.name === "AbortError") {
      throw new TransportError(504, "upstream request timed out");
    }
    throw new TransportError(502, "upstream request failed");
  } finally {
    clearTimeout(timer);
  }
  if (response.status === 400 || response.status === 401 || response.status === 403 || response.status === 413) {
    throw new TransportError(response.status, safeUpstreamMessage(response));
  }
  if (!response.ok) {
    throw new TransportError(502, "unexpected upstream response");
  }
  let parsed;
  try {
    parsed = await response.json();
  } catch {
    throw new TransportError(502, "invalid upstream response");
  }
  if (!isIngestSuccess(parsed)) {
    throw new TransportError(502, "invalid upstream response");
  }
  return parsed;
}
function safeUpstreamMessage(response) {
  switch (response.status) {
    case 400:
      return "bad request";
    case 401:
      return "unauthorized";
    case 403:
      return "project/key app mismatch";
    case 413:
      return "payload too large";
    default:
      return "upstream error";
  }
}

// src/server/validation.ts
function readString(form, name) {
  const value = form.get(name);
  if (value === null) return void 0;
  if (typeof value !== "string") {
    throw new ValidationError(400, `field ${name} must be a string`);
  }
  return value;
}
function requireBounded(value, name, max) {
  if (value === void 0) {
    throw new ValidationError(400, `field ${name} is required`);
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw new ValidationError(400, `field ${name} is required`);
  }
  if (value.length > max) {
    throw new ValidationError(400, `field ${name} exceeds maximum length`);
  }
  return value;
}
function optionalBounded(value, name, max) {
  if (value === void 0) return void 0;
  const trimmed = value.trim();
  if (trimmed.length === 0) return void 0;
  if (value.length > max) {
    throw new ValidationError(400, `field ${name} exceeds maximum length`);
  }
  return value;
}
function validateReport(form) {
  const title = requireBounded(
    readString(form, FIELD.TITLE),
    FIELD.TITLE,
    LIMITS.MAX_TITLE_LEN
  );
  const details = requireBounded(
    readString(form, FIELD.DETAILS),
    FIELD.DETAILS,
    LIMITS.MAX_DETAILS_LEN
  );
  const severityRaw = readString(form, FIELD.SEVERITY);
  if (!isSeverity(severityRaw)) {
    throw new ValidationError(400, "field severity must be P0, P1, or P2");
  }
  const severity = severityRaw;
  const idempotencyKey = requireBounded(
    readString(form, FIELD.IDEMPOTENCY_KEY),
    FIELD.IDEMPOTENCY_KEY,
    LIMITS.MAX_IDEMPOTENCY_KEY_LEN
  );
  const clientStakeholder = requireBounded(
    readString(form, FIELD.STAKEHOLDER),
    FIELD.STAKEHOLDER,
    LIMITS.MAX_STAKEHOLDER_LEN
  );
  const rawSubmitterEmail = optionalBounded(
    readString(form, FIELD.SUBMITTER_EMAIL),
    FIELD.SUBMITTER_EMAIL,
    LIMITS.MAX_SUBMITTER_EMAIL_LEN
  );
  let clientSubmitterEmail;
  if (rawSubmitterEmail !== void 0) {
    const normalized = normalizeEmail(rawSubmitterEmail);
    if (!isPlausibleEmail(normalized)) {
      throw new ValidationError(400, "field submitter_email is not a valid email");
    }
    clientSubmitterEmail = normalized;
  }
  const pageUrl = optionalBounded(
    readString(form, FIELD.PAGE_URL),
    FIELD.PAGE_URL,
    LIMITS.MAX_PAGE_URL_LEN
  );
  const project = optionalBounded(
    readString(form, FIELD.PROJECT),
    FIELD.PROJECT,
    LIMITS.MAX_PROJECT_LEN
  );
  const posthogSessionId = optionalBounded(
    readString(form, FIELD.SESSION_ID),
    FIELD.SESSION_ID,
    LIMITS.MAX_SESSION_ID_LEN
  );
  const posthogReplayUrl = optionalBounded(
    readString(form, FIELD.REPLAY_URL),
    FIELD.REPLAY_URL,
    LIMITS.MAX_REPLAY_URL_LEN
  );
  const hasSession = posthogSessionId !== void 0;
  const hasReplay = posthogReplayUrl !== void 0;
  if (hasSession !== hasReplay) {
    throw new ValidationError(
      400,
      "replay fields must be provided together or omitted together"
    );
  }
  const rawFiles = form.getAll(FIELD.FILES);
  const files = [];
  for (const entry of rawFiles) {
    if (typeof entry === "string") {
      throw new ValidationError(400, "files field must contain file uploads");
    }
    files.push(entry);
  }
  if (files.length > LIMITS.MAX_FILES) {
    throw new ValidationError(
      400,
      `at most ${LIMITS.MAX_FILES} attachments are allowed`
    );
  }
  let aggregate = 0;
  for (const file of files) {
    if (!isAllowedImageMime(file.type)) {
      throw new ValidationError(400, "attachments must be images");
    }
    if (file.size > LIMITS.MAX_FILE_BYTES) {
      throw new ValidationError(413, "an attachment exceeds the size limit");
    }
    aggregate += file.size;
  }
  if (aggregate > LIMITS.ATTACHMENT_BUDGET_BYTES) {
    throw new ValidationError(413, "attachments exceed the total size limit");
  }
  return {
    title,
    details,
    severity,
    idempotencyKey,
    clientStakeholder,
    clientSubmitterEmail,
    pageUrl,
    project,
    posthogSessionId,
    posthogReplayUrl,
    files
  };
}
function buildOutboundForm(report, trustedStakeholder, submitterEmail) {
  const out = new FormData();
  out.set(FIELD.TITLE, report.title);
  out.set(FIELD.DETAILS, report.details);
  out.set(FIELD.SEVERITY, report.severity);
  out.set(FIELD.IDEMPOTENCY_KEY, report.idempotencyKey);
  out.set(FIELD.STAKEHOLDER, trustedStakeholder);
  if (submitterEmail !== void 0 && submitterEmail.length > 0) {
    out.set(FIELD.SUBMITTER_EMAIL, submitterEmail);
  }
  if (report.pageUrl !== void 0) out.set(FIELD.PAGE_URL, report.pageUrl);
  if (report.project !== void 0) out.set(FIELD.PROJECT, report.project);
  if (report.posthogSessionId !== void 0) {
    out.set(FIELD.SESSION_ID, report.posthogSessionId);
  }
  if (report.posthogReplayUrl !== void 0) {
    out.set(FIELD.REPLAY_URL, report.posthogReplayUrl);
  }
  for (const file of report.files) {
    out.append(FIELD.FILES, file, file.name);
  }
  return out;
}

// src/server/create-bug-report-route.ts
function normalizeReporter(resolved) {
  if (resolved == null) return null;
  if (typeof resolved === "string") {
    const name2 = resolved.trim();
    return name2.length > 0 ? { name: name2 } : null;
  }
  const email = resolved.email ? normalizeEmail(resolved.email) : "";
  const name = resolved.name ? resolved.name.trim() : "";
  if (email.length === 0 && name.length === 0) return null;
  return {
    email: email.length > 0 ? email : void 0,
    name: name.length > 0 ? name : void 0
  };
}
function isProduction() {
  return typeof process !== "undefined" && process.env?.NODE_ENV === "production";
}
async function readCappedBody(request) {
  const buf = await request.arrayBuffer();
  if (buf.byteLength > LIMITS.RAW_REQUEST_MAX_BYTES) {
    throw new ValidationError(413, "request body too large");
  }
  return new Request(request.url, {
    method: request.method,
    headers: request.headers,
    body: buf
  });
}
function createBugReportRoute(config) {
  const { ingestUrl, ingestKey, getReporter, timeoutMs, fetchImpl } = config;
  let warnedMissingReporter = false;
  function warnMissingReporterOnce() {
    if (getReporter || warnedMissingReporter) return;
    warnedMissingReporter = true;
    if (isProduction()) {
      console.warn(
        "[bug-reporter] getReporter is not configured: the reporter (stakeholder) is client-controlled and NOT server-verified."
      );
    } else {
      console.warn(
        "[bug-reporter] getReporter is not configured: the reporter (stakeholder) is client-controlled and NOT server-verified. Configure getReporter in createBugReportRoute({ getReporter }) to stamp a trusted reporter from your authenticated session."
      );
    }
  }
  async function POST(request) {
    warnMissingReporterOnce();
    try {
      const contentType = request.headers.get("content-type") ?? "";
      if (!contentType.toLowerCase().includes("multipart/form-data")) {
        return jsonError(400, "content-type must be multipart/form-data");
      }
      const capped = await readCappedBody(request);
      let form;
      try {
        form = await capped.formData();
      } catch {
        return jsonError(400, "malformed multipart body");
      }
      const report = validateReport(form);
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
        submitterEmail
      );
      const result = await forwardToIngest({
        ingestUrl,
        ingestKey,
        form: outbound,
        timeoutMs,
        fetchImpl
      });
      return new Response(JSON.stringify({ id: result.id, url: result.url }), {
        status: 200,
        headers: { "content-type": "application/json" }
      });
    } catch (err) {
      if (err instanceof ValidationError) {
        return jsonError(err.status, err.message);
      }
      if (err instanceof TransportError) {
        return jsonError(err.status, err.message);
      }
      return jsonError(500, "internal error");
    }
  }
  return { POST };
}

exports.ALLOWED_IMAGE_MIME = ALLOWED_IMAGE_MIME;
exports.FIELD = FIELD;
exports.INGEST_KEY_HEADER = INGEST_KEY_HEADER;
exports.LIMITS = LIMITS;
exports.SEVERITIES = SEVERITIES;
exports.TransportError = TransportError;
exports.ValidationError = ValidationError;
exports.buildOutboundForm = buildOutboundForm;
exports.createBugReportRoute = createBugReportRoute;
exports.forwardToIngest = forwardToIngest;
exports.isAllowedImageMime = isAllowedImageMime;
exports.isPlausibleEmail = isPlausibleEmail;
exports.isSeverity = isSeverity;
exports.normalizeEmail = normalizeEmail;
exports.validateReport = validateReport;
