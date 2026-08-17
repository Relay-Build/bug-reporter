/**
 * Build and send the same-origin multipart submission from the client.
 * The client never sends an account id and never talks to Base Camp directly.
 */

import { FIELD, type Severity } from "../shared/types.js";
import { buildDetailsWithContext, type DiagnosticContext } from "./context.js";
import type { ProcessedImage } from "./image-processing.js";
import type { ReplayFields } from "./posthog.js";

export type SubmissionInput = {
  title: string;
  /** ORIGINAL user details; the context block is appended here at build time. */
  userDetails: string;
  severity: Severity;
  stakeholder: string;
  /**
   * Client-supplied reporter email (degrade fallback). The server overwrites it
   * with the trusted getReporter email when configured. Omitted when absent.
   */
  submitterEmail?: string;
  idempotencyKey: string;
  context: DiagnosticContext;
  pageUrl?: string;
  project?: string;
  replay?: ReplayFields;
  images: ProcessedImage[];
};

/**
 * Build the outbound FormData. The diagnostic block is always rebuilt from the
 * original user details so retries never duplicate it. `page_url` is sent as a
 * real field, not inside the details block.
 */
export function buildSubmissionForm(input: SubmissionInput): FormData {
  const form = new FormData();
  form.set(FIELD.TITLE, input.title);
  form.set(
    FIELD.DETAILS,
    buildDetailsWithContext(input.userDetails, input.context),
  );
  form.set(FIELD.SEVERITY, input.severity);
  form.set(FIELD.STAKEHOLDER, input.stakeholder);
  if (input.submitterEmail) {
    form.set(FIELD.SUBMITTER_EMAIL, input.submitterEmail);
  }
  form.set(FIELD.IDEMPOTENCY_KEY, input.idempotencyKey);

  if (input.pageUrl) form.set(FIELD.PAGE_URL, input.pageUrl);
  if (input.project) form.set(FIELD.PROJECT, input.project);
  if (input.replay) {
    form.set(FIELD.SESSION_ID, input.replay.posthog_session_id);
    form.set(FIELD.REPLAY_URL, input.replay.posthog_replay_url);
  }

  input.images.forEach((img, i) => {
    const file = new File([img.blob], img.name || `attachment-${i}.jpg`, {
      type: img.blob.type || "image/jpeg",
    });
    form.append(FIELD.FILES, file, file.name);
  });

  return form;
}

export type SubmitResult =
  | { ok: true; id?: string }
  | { ok: false; status: number; retryable: boolean };

/** POST the multipart form to the same-origin endpoint. */
export async function submitReport(
  endpoint: string,
  form: FormData,
  fetchImpl: typeof fetch = fetch,
): Promise<SubmitResult> {
  let response: Response;
  try {
    response = await fetchImpl(endpoint, { method: "POST", body: form });
  } catch {
    // Network failure is retryable.
    return { ok: false, status: 0, retryable: true };
  }

  if (response.ok) {
    let id: string | undefined;
    try {
      const data = (await response.json()) as { id?: unknown };
      if (typeof data.id === "string") id = data.id;
    } catch {
      // Success without a parseable body is still success.
    }
    return { ok: true, id };
  }

  // 4xx are not retryable (except 429); 5xx are retryable.
  const retryable = response.status >= 500 || response.status === 429;
  return { ok: false, status: response.status, retryable };
}
