// @vitest-environment node
import { describe, it, expect, vi } from "vitest";
import { forwardToIngest } from "../../src/server/transport.js";
import { TransportError } from "../../src/server/errors.js";
import { INGEST_KEY_HEADER } from "../../src/shared/types.js";

function form(): FormData {
  const f = new FormData();
  f.set("title", "t");
  return f;
}

describe("forwardToIngest", () => {
  it("forwards the ingest key via x-bug-ingest-key and returns { id, url }", async () => {
    let seenKey: string | null = null;
    const fetchImpl = (async (_url: unknown, init?: RequestInit) => {
      seenKey = new Headers(init?.headers).get(INGEST_KEY_HEADER);
      return new Response(JSON.stringify({ id: "abc", url: "internal://abc" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;

    const result = await forwardToIngest({
      ingestUrl: "https://ingest.example",
      ingestKey: "secret-key",
      form: form(),
      fetchImpl,
    });

    expect(seenKey).toBe("secret-key");
    expect(result).toEqual({ id: "abc", url: "internal://abc" });
  });

  it("passes upstream 400/401/403/413 through", async () => {
    for (const status of [400, 401, 403, 413]) {
      const fetchImpl = (async () =>
        new Response(JSON.stringify({ error: "x" }), {
          status,
        })) as typeof fetch;
      await expect(
        forwardToIngest({
          ingestUrl: "u",
          ingestKey: "k",
          form: form(),
          fetchImpl,
        }),
      ).rejects.toMatchObject({ status });
    }
  });

  it("surfaces upstream 403 as a distinct, non-502 app-mismatch error", async () => {
    const fetchImpl = (async () =>
      new Response(JSON.stringify({ error: "project/key app mismatch" }), {
        status: 403,
      })) as typeof fetch;
    await expect(
      forwardToIngest({ ingestUrl: "u", ingestKey: "k", form: form(), fetchImpl }),
    ).rejects.toMatchObject({ status: 403, message: "project/key app mismatch" });
  });

  it("maps timeout (abort) to 504", async () => {
    const fetchImpl = (async (_url: unknown, init?: RequestInit) => {
      return await new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          const err = new Error("aborted");
          err.name = "AbortError";
          reject(err);
        });
      });
    }) as typeof fetch;

    await expect(
      forwardToIngest({
        ingestUrl: "u",
        ingestKey: "k",
        form: form(),
        fetchImpl,
        timeoutMs: 5,
      }),
    ).rejects.toMatchObject({ status: 504 });
  });

  it("maps network failure to 502", async () => {
    const fetchImpl = (async () => {
      throw new TypeError("network down");
    }) as typeof fetch;
    await expect(
      forwardToIngest({ ingestUrl: "u", ingestKey: "k", form: form(), fetchImpl }),
    ).rejects.toMatchObject({ status: 502 });
  });

  it("maps invalid JSON to 502", async () => {
    const fetchImpl = (async () =>
      new Response("<<notjson>>", {
        status: 200,
        headers: { "content-type": "application/json" },
      })) as typeof fetch;
    await expect(
      forwardToIngest({ ingestUrl: "u", ingestKey: "k", form: form(), fetchImpl }),
    ).rejects.toMatchObject({ status: 502 });
  });

  it("maps invalid success shape to 502", async () => {
    const fetchImpl = (async () =>
      new Response(JSON.stringify({ nope: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })) as typeof fetch;
    await expect(
      forwardToIngest({ ingestUrl: "u", ingestKey: "k", form: form(), fetchImpl }),
    ).rejects.toMatchObject({ status: 502 });
  });

  it("maps unexpected upstream status to 502", async () => {
    const fetchImpl = (async () =>
      new Response("", { status: 503 })) as typeof fetch;
    await expect(
      forwardToIngest({ ingestUrl: "u", ingestKey: "k", form: form(), fetchImpl }),
    ).rejects.toBeInstanceOf(TransportError);
  });
});
