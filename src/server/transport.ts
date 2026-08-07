/**
 * Pure server-to-server transport to the Base Camp ingest endpoint.
 *
 * The ingest key is an explicit argument — this module never reads an
 * environment variable. `fetch` builds the multipart boundary from the
 * FormData. Upstream 400/401/413 pass through; timeout maps to 504; network
 * failure, bad JSON, bad success shape, and unexpected upstream statuses map
 * to safe 502. Never logs payloads, files, reporter fields, URLs, or the key.
 */

import { INGEST_KEY_HEADER, type IngestSuccess } from "../shared/types.js";
import { TransportError } from "./errors.js";

/** Bounded timeout for the upstream request. */
const DEFAULT_TIMEOUT_MS = 15_000;

export type ForwardArgs = {
  ingestUrl: string;
  ingestKey: string;
  form: FormData;
  timeoutMs?: number;
  /** Injectable for tests; defaults to global fetch. */
  fetchImpl?: typeof fetch;
};

function isIngestSuccess(value: unknown): value is IngestSuccess {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { id?: unknown }).id === "string" &&
    ((value as { url?: unknown }).url === undefined ||
      typeof (value as { url?: unknown }).url === "string")
  );
}

/**
 * Forward validated FormData to the ingest endpoint. Returns the upstream
 * `{ id, url }` on success. Throws {@link TransportError} with a client-safe
 * status on any failure.
 */
export async function forwardToIngest(
  args: ForwardArgs,
): Promise<IngestSuccess> {
  const {
    ingestUrl,
    ingestKey,
    form,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    fetchImpl = fetch,
  } = args;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let response: Response;
  try {
    response = await fetchImpl(ingestUrl, {
      method: "POST",
      headers: { [INGEST_KEY_HEADER]: ingestKey },
      body: form,
      signal: controller.signal,
    });
  } catch (err) {
    // AbortError -> timeout -> 504; anything else is a network failure -> 502.
    if (err instanceof Error && err.name === "AbortError") {
      throw new TransportError(504, "upstream request timed out");
    }
    throw new TransportError(502, "upstream request failed");
  } finally {
    clearTimeout(timer);
  }

  // Pass documented upstream client errors through unchanged.
  //
  // 403 is a terminal misconfiguration (the request's project label does not
  // match the ingest key's app — the Base Camp "wrong app" cross-check). It is
  // deliberately NOT mapped to 502: a 502/504 signals a transient/unexpected
  // failure that a client may retry, whereas a 403 will never succeed on retry
  // and must be surfaced as a distinct, non-retryable setup error.
  if (
    response.status === 400 ||
    response.status === 401 ||
    response.status === 403 ||
    response.status === 413
  ) {
    throw new TransportError(response.status, safeUpstreamMessage(response));
  }

  if (!response.ok) {
    throw new TransportError(502, "unexpected upstream response");
  }

  let parsed: unknown;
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

function safeUpstreamMessage(response: Response): string {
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
