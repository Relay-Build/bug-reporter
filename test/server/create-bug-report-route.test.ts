// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from "vitest";
import { createBugReportRoute } from "../../src/server/create-bug-report-route.js";
import { createMockIngest } from "../helpers/mock-ingest.js";
import { INGEST_KEY_HEADER } from "../../src/shared/types.js";

type FormShape = {
  title?: string;
  details?: string;
  severity?: string;
  stakeholder?: string;
  submitter_email?: string;
  idempotency_key?: string;
  page_url?: string;
  project?: string;
  posthog_session_id?: string;
  posthog_replay_url?: string;
  files?: File[];
};

function makeForm(overrides: FormShape = {}): FormData {
  const base: FormShape = {
    title: "Broken button",
    details: "It does not click",
    severity: "P1",
    stakeholder: "Client Name",
    idempotency_key: "idem-123",
    ...overrides,
  };
  const form = new FormData();
  for (const [key, value] of Object.entries(base)) {
    if (value === undefined) continue;
    if (key === "files") {
      for (const f of value as File[]) form.append("files", f, f.name);
    } else {
      form.set(key, value as string);
    }
  }
  return form;
}

function makeRequest(form: FormData): Request {
  return new Request("https://app.example/api/bug-report", {
    method: "POST",
    body: form,
  });
}

function imageFile(bytes: number, type = "image/png", name = "a.png"): File {
  return new File([new Uint8Array(bytes)], name, { type });
}

let ingest: ReturnType<typeof createMockIngest>;
beforeEach(() => {
  ingest = createMockIngest();
});

function route(config: Partial<Parameters<typeof createBugReportRoute>[0]> = {}) {
  return createBugReportRoute({
    ingestUrl: "https://ingest.example",
    ingestKey: "server-key",
    fetchImpl: ingest.handler,
    ...config,
  });
}

describe("createBugReportRoute — validation", () => {
  it("rejects non-multipart content type with 400", async () => {
    const { POST } = route();
    const res = await POST(
      new Request("https://app.example/api/bug-report", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      }),
    );
    expect(res.status).toBe(400);
  });

  it("rejects missing title/details with 400", async () => {
    const { POST } = route();
    expect((await POST(makeRequest(makeForm({ title: undefined })))).status).toBe(
      400,
    );
    expect(
      (await POST(makeRequest(makeForm({ details: undefined })))).status,
    ).toBe(400);
  });

  it("rejects blank (whitespace-only) required fields with 400", async () => {
    const { POST } = route();
    expect((await POST(makeRequest(makeForm({ title: "   " })))).status).toBe(
      400,
    );
  });

  it("rejects invalid severity with 400", async () => {
    const { POST } = route();
    const res = await POST(makeRequest(makeForm({ severity: "P9" })));
    expect(res.status).toBe(400);
  });

  it("rejects too many files with 400", async () => {
    const { POST } = route();
    const files = Array.from({ length: 6 }, (_, i) =>
      imageFile(10, "image/png", `f${i}.png`),
    );
    const res = await POST(makeRequest(makeForm({ files })));
    expect(res.status).toBe(400);
  });

  it("rejects non-image MIME with 400", async () => {
    const { POST } = route();
    const files = [imageFile(10, "text/plain", "note.txt")];
    const res = await POST(makeRequest(makeForm({ files })));
    expect(res.status).toBe(400);
  });

  it("rejects a per-file overflow with 413", async () => {
    const { POST } = route();
    const files = [imageFile(4_000_001, "image/png")];
    const res = await POST(makeRequest(makeForm({ files })));
    expect(res.status).toBe(413);
  });

  it("rejects aggregate overflow with 413", async () => {
    const { POST } = route();
    const files = [
      imageFile(3_000_000, "image/png", "a.png"),
      imageFile(1_500_000, "image/png", "b.png"),
    ];
    const res = await POST(makeRequest(makeForm({ files })));
    expect(res.status).toBe(413);
  });

  it("rejects inconsistent partial replay input with 400", async () => {
    const { POST } = route();
    const res = await POST(
      makeRequest(makeForm({ posthog_session_id: "s-1" })),
    );
    expect(res.status).toBe(400);
  });

  it("accepts both replay fields present", async () => {
    const { POST } = route();
    const res = await POST(
      makeRequest(
        makeForm({
          posthog_session_id: "s-1",
          posthog_replay_url: "https://ph.example/replay/s-1?t=0",
        }),
      ),
    );
    expect(res.status).toBe(200);
    expect(ingest.requests[0]?.fields.posthog_session_id).toBe("s-1");
  });

  it("accepts both replay fields absent (graceful degrade)", async () => {
    const { POST } = route();
    const res = await POST(makeRequest(makeForm()));
    expect(res.status).toBe(200);
    expect(ingest.requests[0]?.fields.posthog_session_id).toBeUndefined();
  });
});

describe("createBugReportRoute — raw body cap", () => {
  it("returns 413 when the raw body exceeds the cap", async () => {
    const { POST } = route();
    // A single ~4.6MB attachment pushes the multipart body over the raw cap.
    const files = [imageFile(4_600_000, "image/png")];
    const res = await POST(makeRequest(makeForm({ files })));
    expect(res.status).toBe(413);
  });
});

describe("createBugReportRoute — trusted reporter", () => {
  it("overwrites a spoofed client stakeholder with the trusted reporter", async () => {
    const { POST } = route({
      getReporter: () => "Trusted Person",
    });
    const res = await POST(
      makeRequest(makeForm({ stakeholder: "Spoofed Attacker" })),
    );
    expect(res.status).toBe(200);
    expect(ingest.requests[0]?.fields.stakeholder).toBe("Trusted Person");
  });

  it("returns 401 when getReporter cannot identify a reporter", async () => {
    const { POST } = route({ getReporter: () => null });
    const res = await POST(makeRequest(makeForm()));
    expect(res.status).toBe(401);
    expect(ingest.requests.length).toBe(0);
  });

  it("returns 401 when getReporter returns an identity with no email or name", async () => {
    const { POST } = route({ getReporter: () => ({ email: "", name: "  " }) });
    const res = await POST(makeRequest(makeForm()));
    expect(res.status).toBe(401);
    expect(ingest.requests.length).toBe(0);
  });
});

describe("createBugReportRoute — submitter_email (stable key)", () => {
  it("stamps the trusted email (normalized) and name from getReporter, overwriting spoofed client values", async () => {
    const { POST } = route({
      getReporter: () => ({ email: "  Ada@Example.COM ", name: "Ada L." }),
    });
    const res = await POST(
      makeRequest(
        makeForm({
          stakeholder: "Spoofed Name",
          submitter_email: "attacker@evil.test",
        }),
      ),
    );
    expect(res.status).toBe(200);
    const fields = ingest.requests[0]!.fields;
    expect(fields.submitter_email).toBe("ada@example.com");
    expect(fields.stakeholder).toBe("Ada L.");
  });

  it("prefers the trusted email even when getReporter returns email only (stakeholder falls back to client name)", async () => {
    const { POST } = route({ getReporter: () => ({ email: "dev@team.io" }) });
    const res = await POST(
      makeRequest(
        makeForm({ stakeholder: "Display Name", submitter_email: "spoof@x.io" }),
      ),
    );
    expect(res.status).toBe(200);
    const fields = ingest.requests[0]!.fields;
    expect(fields.submitter_email).toBe("dev@team.io");
    expect(fields.stakeholder).toBe("Display Name");
  });

  it("degrades to the validated client email when getReporter is omitted", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { POST } = route(); // no getReporter
    const res = await POST(
      makeRequest(makeForm({ submitter_email: "Client@Example.com" })),
    );
    expect(res.status).toBe(200);
    // Normalized to lower-case by validation.
    expect(ingest.requests[0]?.fields.submitter_email).toBe(
      "client@example.com",
    );
    warn.mockRestore();
  });

  it("omits submitter_email entirely when no email is available", async () => {
    const { POST } = route({ getReporter: () => "Name Only" });
    const res = await POST(makeRequest(makeForm()));
    expect(res.status).toBe(200);
    expect(ingest.requests[0]?.fields.submitter_email).toBeUndefined();
  });

  it("rejects a malformed client submitter_email with 400", async () => {
    const { POST } = route();
    const res = await POST(
      makeRequest(makeForm({ submitter_email: "not-an-email" })),
    );
    expect(res.status).toBe(400);
    expect(ingest.requests.length).toBe(0);
  });
});

describe("createBugReportRoute — getReporter omitted warning", () => {
  it("warns once, production-safe, without logging identity; uses fallback", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { POST } = route(); // no getReporter
    const res1 = await POST(makeRequest(makeForm({ stakeholder: "Client A" })));
    const res2 = await POST(makeRequest(makeForm({ stakeholder: "Client B" })));

    expect(res1.status).toBe(200);
    expect(res2.status).toBe(200);
    // Fallback preserves the client-supplied name.
    expect(ingest.requests[0]?.fields.stakeholder).toBe("Client A");
    // Warns exactly once per factory instance.
    expect(warn).toHaveBeenCalledTimes(1);
    const message = warn.mock.calls[0]?.join(" ") ?? "";
    expect(message).toContain("getReporter");
    // Never logs reporter identity.
    expect(message).not.toContain("Client A");
    expect(message).not.toContain("Client B");
    warn.mockRestore();
  });
});

describe("createBugReportRoute — outbound form + key forwarding", () => {
  it("sends only validated fields and forwards the exact key", async () => {
    const { POST } = route({ getReporter: () => "Trusted" });
    const form = makeForm({
      page_url: "https://app.example/x",
      project: "some-project",
    });
    // Plant an unknown field that must be dropped.
    form.set("evil", "should-not-forward");
    const res = await POST(makeRequest(form));
    expect(res.status).toBe(200);

    const recorded = ingest.requests[0]!;
    expect(recorded.headers[INGEST_KEY_HEADER]).toBe("server-key");
    expect(recorded.fields.evil).toBeUndefined();
    expect(recorded.fields.title).toBe("Broken button");
    expect(recorded.fields.page_url).toBe("https://app.example/x");
    expect(recorded.fields.project).toBe("some-project");
    expect(recorded.fields.stakeholder).toBe("Trusted");
  });

  it("does not send an account id field", async () => {
    const { POST } = route();
    await POST(makeRequest(makeForm()));
    const fields = ingest.requests[0]!.fields;
    expect(fields).not.toHaveProperty("account_id");
    expect(fields).not.toHaveProperty("accountId");
  });
});

describe("createBugReportRoute — upstream error mapping", () => {
  it("maps upstream 400/401/403/413 through", async () => {
    for (const mode of ["400", "401", "403", "413"] as const) {
      ingest.reset();
      ingest.setMode(mode);
      const { POST } = route();
      const res = await POST(makeRequest(makeForm()));
      expect(res.status).toBe(Number(mode));
    }
  });

  it("surfaces an upstream 403 as 403 (never 502) with the app-mismatch reason", async () => {
    ingest.setMode("403");
    const { POST } = route();
    const res = await POST(makeRequest(makeForm()));
    expect(res.status).toBe(403);
    expect(res.status).not.toBe(502);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe("project/key app mismatch");
  });

  it("maps a 500 upstream to 502", async () => {
    ingest.setMode("500");
    const { POST } = route();
    const res = await POST(makeRequest(makeForm()));
    expect(res.status).toBe(502);
  });

  it("maps a malformed upstream body to 502", async () => {
    ingest.setMode("malformed");
    const { POST } = route();
    const res = await POST(makeRequest(makeForm()));
    expect(res.status).toBe(502);
  });

  it("dedupes on idempotency key (returns the original id)", async () => {
    const { POST } = route();
    const r1 = await POST(makeRequest(makeForm({ idempotency_key: "dup-1" })));
    const r2 = await POST(makeRequest(makeForm({ idempotency_key: "dup-1" })));
    const b1 = (await r1.json()) as { id: string };
    const b2 = (await r2.json()) as { id: string };
    expect(b1.id).toBe(b2.id);
  });
});
