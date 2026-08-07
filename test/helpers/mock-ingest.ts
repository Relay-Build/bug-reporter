/**
 * Local mock of the Base Camp ingest endpoint (§2). No network, no live
 * endpoint. Records received headers + FormData for assertions, dedupes by
 * idempotency key, and supports deterministic failure modes.
 */

import { INGEST_KEY_HEADER } from "../../src/shared/types.js";

export type MockMode =
  | "ok"
  | "400"
  | "401"
  | "403"
  | "413"
  | "500"
  | "delayed"
  | "malformed";

export type RecordedRequest = {
  headers: Record<string, string>;
  fields: Record<string, string>;
  files: { field: string; name: string; type: string; size: number }[];
  idempotencyKey: string | undefined;
};

export type MockIngest = {
  /** A fetch-compatible handler to inject into the transport/route. */
  handler: typeof fetch;
  requests: RecordedRequest[];
  setMode: (mode: MockMode) => void;
  reset: () => void;
};

export function createMockIngest(initialMode: MockMode = "ok"): MockIngest {
  let mode: MockMode = initialMode;
  const requests: RecordedRequest[] = [];
  const seen = new Map<string, string>(); // idempotencyKey -> id
  let counter = 0;

  const handler = (async (
    _input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> => {
    const headers = normalizeHeaders(init?.headers);
    const body = init?.body;
    const fields: Record<string, string> = {};
    const files: RecordedRequest["files"] = [];

    if (body instanceof FormData) {
      for (const [key, value] of body.entries()) {
        if (typeof value === "string") {
          fields[key] = value;
        } else {
          files.push({
            field: key,
            name: value.name,
            type: value.type,
            size: value.size,
          });
        }
      }
    }

    const idempotencyKey = fields["idempotency_key"];
    requests.push({ headers, fields, files, idempotencyKey });

    if (mode === "delayed") {
      await new Promise((r) => setTimeout(r, 50));
    }
    if (mode === "400") return jsonResponse(400, { error: "bad body" });
    if (mode === "401") return jsonResponse(401, { error: "bad key" });
    if (mode === "403") {
      return jsonResponse(403, { error: "project/key app mismatch" });
    }
    if (mode === "413") return jsonResponse(413, { error: "too large" });
    if (mode === "500") return jsonResponse(500, { error: "boom" });
    if (mode === "malformed") {
      return new Response("<<not json>>", {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }

    // Dedupe by idempotency key: return the original id.
    if (idempotencyKey && seen.has(idempotencyKey)) {
      return jsonResponse(200, {
        id: seen.get(idempotencyKey),
        url: `https://basecamp.example/internal/${seen.get(idempotencyKey)}`,
      });
    }
    counter += 1;
    const id = `mock-${counter}`;
    if (idempotencyKey) seen.set(idempotencyKey, id);
    return jsonResponse(200, {
      id,
      url: `https://basecamp.example/internal/${id}`,
    });
  }) as typeof fetch;

  return {
    handler,
    requests,
    setMode: (m) => {
      mode = m;
    },
    reset: () => {
      requests.length = 0;
      seen.clear();
      counter = 0;
      mode = initialMode;
    },
  };
}

function normalizeHeaders(
  headers: HeadersInit | undefined,
): Record<string, string> {
  const out: Record<string, string> = {};
  if (!headers) return out;
  const h = new Headers(headers);
  h.forEach((value, key) => {
    out[key.toLowerCase()] = value;
  });
  return out;
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

export { INGEST_KEY_HEADER };
