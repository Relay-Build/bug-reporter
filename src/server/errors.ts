/**
 * Error helpers for the server route. All responses are JSON with a safe,
 * non-leaking message. We never echo payloads, reporter fields, or the key.
 */

export type ErrorBody = { error: string };

export function jsonError(status: number, message: string): Response {
  const body: ErrorBody = { error: message };
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/** A validation failure the route maps directly to a status + safe message. */
export class ValidationError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "ValidationError";
    this.status = status;
  }
}

/** A failure that occurred while talking to the upstream ingest endpoint. */
export class TransportError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "TransportError";
    this.status = status;
  }
}
