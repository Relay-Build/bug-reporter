#!/usr/bin/env tsx
/**
 * Standalone local mock ingest server for manual/dev testing. Implements the
 * §2 contract with an in-memory idempotency store. No Base Camp URL, key, or
 * external network access required.
 *
 * Usage: `npm run mock-ingest` (PORT env optional, default 8788).
 * Modes can be forced per-request with the `x-mock-mode` header:
 *   ok | 400 | 401 | 403 | 413 | 500 | delayed | malformed
 */

import { createServer } from "node:http";
import { INGEST_KEY_HEADER } from "../src/shared/types.js";

const PORT = Number(process.env.PORT ?? 8788);
const seen = new Map<string, string>();
let counter = 0;

const server = createServer((req, res) => {
  if (req.method !== "POST") {
    res.writeHead(405).end(JSON.stringify({ error: "method not allowed" }));
    return;
  }

  const mode = (req.headers["x-mock-mode"] as string) || "ok";
  const hasKey = Boolean(req.headers[INGEST_KEY_HEADER]);

  const chunks: Buffer[] = [];
  req.on("data", (c: Buffer) => chunks.push(c));
  req.on("end", () => {
    const raw = Buffer.concat(chunks);
    // Best-effort idempotency-key extraction from the multipart body.
    const text = raw.toString("latin1");
    const match = text.match(
      /name="idempotency_key"\r?\n\r?\n([^\r\n]+)/,
    );
    const idempotencyKey = match?.[1];

    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(typeof body === "string" ? body : JSON.stringify(body));
    };

    if (!hasKey) return send(401, { error: "missing key" });
    if (mode === "400") return send(400, { error: "bad body" });
    if (mode === "401") return send(401, { error: "bad key" });
    if (mode === "403") return send(403, { error: "project/key app mismatch" });
    if (mode === "413") return send(413, { error: "too large" });
    if (mode === "500") return send(500, { error: "boom" });
    if (mode === "malformed") return send(200, "<<not json>>");

    const respond = () => {
      if (idempotencyKey && seen.has(idempotencyKey)) {
        const id = seen.get(idempotencyKey)!;
        return send(200, { id, url: `internal://${id}` });
      }
      counter += 1;
      const id = `mock-${counter}`;
      if (idempotencyKey) seen.set(idempotencyKey, id);
      return send(200, { id, url: `internal://${id}` });
    };

    if (mode === "delayed") setTimeout(respond, 100);
    else respond();
  });
});

server.listen(PORT, () => {
  console.log(`mock ingest listening on http://localhost:${PORT}`);
});
