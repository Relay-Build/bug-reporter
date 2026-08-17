/**
 * Server-side validation for the incoming bug report. Produces a set of
 * validated, trusted values from which the outbound FormData is rebuilt.
 * Unknown fields are dropped by construction: we only read the fields we know.
 */

import {
  FIELD,
  LIMITS,
  isAllowedImageMime,
  isPlausibleEmail,
  isSeverity,
  normalizeEmail,
  type Severity,
} from "../shared/types.js";
import { ValidationError } from "./errors.js";

export type ValidatedReport = {
  title: string;
  details: string;
  severity: Severity;
  idempotencyKey: string;
  /** Reporter display name from the client (fallback only; may be overwritten). */
  clientStakeholder: string;
  /**
   * Reporter email from the client (fallback only; overwritten by the trusted
   * getReporter email when configured). Normalized + shape-checked.
   */
  clientSubmitterEmail?: string;
  pageUrl?: string;
  project?: string;
  posthogSessionId?: string;
  posthogReplayUrl?: string;
  files: File[];
};

function readString(form: FormData, name: string): string | undefined {
  const value = form.get(name);
  if (value === null) return undefined;
  if (typeof value !== "string") {
    throw new ValidationError(400, `field ${name} must be a string`);
  }
  return value;
}

function requireBounded(
  value: string | undefined,
  name: string,
  max: number,
): string {
  if (value === undefined) {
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

function optionalBounded(
  value: string | undefined,
  name: string,
  max: number,
): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  if (trimmed.length === 0) return undefined;
  if (value.length > max) {
    throw new ValidationError(400, `field ${name} exceeds maximum length`);
  }
  return value;
}

/**
 * Parse and validate the multipart FormData. Enforces field presence, bounded
 * lengths, severity, image MIME + per-file + aggregate size caps, and replay
 * consistency. Throws {@link ValidationError} on the first failure.
 */
export function validateReport(form: FormData): ValidatedReport {
  const title = requireBounded(
    readString(form, FIELD.TITLE),
    FIELD.TITLE,
    LIMITS.MAX_TITLE_LEN,
  );
  const details = requireBounded(
    readString(form, FIELD.DETAILS),
    FIELD.DETAILS,
    LIMITS.MAX_DETAILS_LEN,
  );

  const severityRaw = readString(form, FIELD.SEVERITY);
  if (!isSeverity(severityRaw)) {
    throw new ValidationError(400, "field severity must be P0, P1, or P2");
  }
  const severity: Severity = severityRaw;

  const idempotencyKey = requireBounded(
    readString(form, FIELD.IDEMPOTENCY_KEY),
    FIELD.IDEMPOTENCY_KEY,
    LIMITS.MAX_IDEMPOTENCY_KEY_LEN,
  );

  // Stakeholder is required from the client as a display fallback, but the
  // route overwrites it with the trusted reporter when getReporter is set.
  const clientStakeholder = requireBounded(
    readString(form, FIELD.STAKEHOLDER),
    FIELD.STAKEHOLDER,
    LIMITS.MAX_STAKEHOLDER_LEN,
  );

  // Optional client-supplied submitter email (a display/degrade fallback). The
  // trusted value comes from getReporter server-side; this is only used when no
  // trusted email is available. Reject a present-but-malformed value.
  const rawSubmitterEmail = optionalBounded(
    readString(form, FIELD.SUBMITTER_EMAIL),
    FIELD.SUBMITTER_EMAIL,
    LIMITS.MAX_SUBMITTER_EMAIL_LEN,
  );
  let clientSubmitterEmail: string | undefined;
  if (rawSubmitterEmail !== undefined) {
    const normalized = normalizeEmail(rawSubmitterEmail);
    if (!isPlausibleEmail(normalized)) {
      throw new ValidationError(400, "field submitter_email is not a valid email");
    }
    clientSubmitterEmail = normalized;
  }

  const pageUrl = optionalBounded(
    readString(form, FIELD.PAGE_URL),
    FIELD.PAGE_URL,
    LIMITS.MAX_PAGE_URL_LEN,
  );
  const project = optionalBounded(
    readString(form, FIELD.PROJECT),
    FIELD.PROJECT,
    LIMITS.MAX_PROJECT_LEN,
  );

  const posthogSessionId = optionalBounded(
    readString(form, FIELD.SESSION_ID),
    FIELD.SESSION_ID,
    LIMITS.MAX_SESSION_ID_LEN,
  );
  const posthogReplayUrl = optionalBounded(
    readString(form, FIELD.REPLAY_URL),
    FIELD.REPLAY_URL,
    LIMITS.MAX_REPLAY_URL_LEN,
  );

  // Replay fields are all-or-nothing. Both absent is fine (graceful degrade).
  // Reject inconsistent partial input rather than manufacturing missing data.
  const hasSession = posthogSessionId !== undefined;
  const hasReplay = posthogReplayUrl !== undefined;
  if (hasSession !== hasReplay) {
    throw new ValidationError(
      400,
      "replay fields must be provided together or omitted together",
    );
  }

  // Files: read every entry named `files`, validate MIME + sizes.
  const rawFiles = form.getAll(FIELD.FILES);
  const files: File[] = [];
  for (const entry of rawFiles) {
    if (typeof entry === "string") {
      throw new ValidationError(400, "files field must contain file uploads");
    }
    files.push(entry);
  }

  if (files.length > LIMITS.MAX_FILES) {
    throw new ValidationError(
      400,
      `at most ${LIMITS.MAX_FILES} attachments are allowed`,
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
    files,
  };
}

/**
 * Rebuild the outbound FormData from validated values only. Drops unknown
 * fields, appends optional values only when present, and guarantees the
 * trusted stakeholder value. `submitterEmail` (the stable key) is appended
 * only when a value is available (trusted or client fallback).
 */
export function buildOutboundForm(
  report: ValidatedReport,
  trustedStakeholder: string,
  submitterEmail?: string,
): FormData {
  const out = new FormData();
  out.set(FIELD.TITLE, report.title);
  out.set(FIELD.DETAILS, report.details);
  out.set(FIELD.SEVERITY, report.severity);
  out.set(FIELD.IDEMPOTENCY_KEY, report.idempotencyKey);
  out.set(FIELD.STAKEHOLDER, trustedStakeholder);
  if (submitterEmail !== undefined && submitterEmail.length > 0) {
    out.set(FIELD.SUBMITTER_EMAIL, submitterEmail);
  }

  if (report.pageUrl !== undefined) out.set(FIELD.PAGE_URL, report.pageUrl);
  if (report.project !== undefined) out.set(FIELD.PROJECT, report.project);
  if (report.posthogSessionId !== undefined) {
    out.set(FIELD.SESSION_ID, report.posthogSessionId);
  }
  if (report.posthogReplayUrl !== undefined) {
    out.set(FIELD.REPLAY_URL, report.posthogReplayUrl);
  }

  for (const file of report.files) {
    out.append(FIELD.FILES, file, file.name);
  }
  return out;
}
