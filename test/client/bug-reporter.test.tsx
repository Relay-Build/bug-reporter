import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { BugReporter, type BugReporterProps } from "../../src/index.js";

function baseProps(overrides: Partial<BugReporterProps> = {}): BugReporterProps {
  return {
    user: { name: "Ada Lovelace", email: "ada@example.com" },
    posthogProjectId: 999,
    ...overrides,
  };
}

let fetchMock: ReturnType<typeof vi.fn>;
let captureMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn(async () =>
    new Response(JSON.stringify({ id: "REF-1", url: "internal://REF-1" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    }),
  );
  vi.stubGlobal("fetch", fetchMock);

  captureMock = vi.fn();
  (window as any).posthog = { capture: captureMock };
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete (window as { posthog?: unknown }).posthog;
  vi.restoreAllMocks();
});

async function getLatestFormData(): Promise<FormData> {
  await waitFor(() => expect(fetchMock).toHaveBeenCalled());
  const body = fetchMock.mock.calls.at(-1)?.[1]?.body;
  expect(body).toBeInstanceOf(FormData);
  return body as FormData;
}

describe("BugReporter — rendering", () => {
  it("throws when posthogProjectId is not provided (no client default)", () => {
    // Suppress React's error logging noise for this expected throw.
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() =>
      render(
        <BugReporter
          {...(baseProps({ posthogProjectId: undefined as unknown as number }))}
        />,
      ),
    ).toThrow(/posthogProjectId is required/);
    spy.mockRestore();
  });

  it("renders nothing when disabled", () => {
    const { container } = render(<BugReporter {...baseProps({ enabled: false })} />);
    expect(container.innerHTML).toBe("");
    expect(document.querySelector(".rbbr-root")).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does no work (and does not throw) when disabled even without posthogProjectId", () => {
    // A host may gate config resolution on `enabled`; a disabled widget must
    // not validate or throw.
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() =>
      render(
        <BugReporter
          {...baseProps({
            enabled: false,
            posthogProjectId: undefined as unknown as number,
          })}
        />,
      ),
    ).not.toThrow();
    expect(document.querySelector(".rbbr-root")).toBeNull();
    spy.mockRestore();
  });

  it("portals a single .rbbr-root into document.body after mount and cleans up on unmount", () => {
    const { unmount } = render(<BugReporter {...baseProps()} />);
    const roots = document.body.querySelectorAll(".rbbr-root");
    expect(roots.length).toBe(1);
    unmount();
    expect(document.body.querySelectorAll(".rbbr-root").length).toBe(0);
  });
});

describe("BugReporter — panel + accessibility", () => {
  it("opens an accessible dialog, focuses the title, and closes on Escape", async () => {
    const user = userEvent.setup();
    render(<BugReporter {...baseProps()} />);
    await user.click(screen.getByRole("button", { name: /report a bug/i }));

    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveAttribute("aria-modal", "true");
    await waitFor(() =>
      expect(document.activeElement).toBe(
        within(dialog).getByLabelText("Title"),
      ),
    );

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("blocks submission until title and details are present", async () => {
    const user = userEvent.setup();
    render(<BugReporter {...baseProps()} />);
    await user.click(screen.getByRole("button", { name: /report a bug/i }));

    const send = screen.getByRole("button", { name: /send report/i });
    expect(send).toBeDisabled();

    await user.type(screen.getByLabelText("Title"), "Title only");
    expect(send).toBeDisabled();
    await user.type(screen.getByLabelText("Details"), "some details");
    expect(send).toBeEnabled();
  });
});

describe("BugReporter — submission", () => {
  async function openAndFill() {
    const user = userEvent.setup();
    render(<BugReporter {...baseProps({ project: "proj-label" })} />);
    await user.click(screen.getByRole("button", { name: /report a bug/i }));
    await user.type(screen.getByLabelText("Title"), "Cannot save");
    await user.type(screen.getByLabelText("Details"), "clicking save fails");
    // Choose severity P0.
    await user.click(screen.getByRole("radio", { name: /P0/i }));
    return user;
  }

  it("submits severity-only analytics and shows a confirmation without a Base Camp URL", async () => {
    const user = await openAndFill();
    await user.click(screen.getByRole("button", { name: /send report/i }));

    await screen.findByText(/report sent/i);
    // Confirmation may show the returned id but never the internal url.
    expect(screen.queryByText(/internal:\/\//)).toBeNull();
    expect(document.body.innerHTML).not.toContain("internal://REF-1");

    // Analytics: severity only, never the title.
    expect(captureMock).toHaveBeenCalledWith("bug_reported", { severity: "P0" });
    const props = captureMock.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(Object.keys(props)).toEqual(["severity"]);
  });

  it("appends the diagnostic block exactly once and keeps page_url a separate field", async () => {
    const user = await openAndFill();
    await user.click(screen.getByRole("button", { name: /send report/i }));

    const form = await getLatestFormData();
    const details = form.get("details") as string;
    expect(details).toContain("clicking save fails");
    expect(details.match(/--- bug reporter context ---/g)?.length).toBe(1);
    // page_url is a real field, not inside the details block.
    expect(form.get("page_url")).toBeTruthy();
    expect(details).not.toContain("page_url");
    // project label forwarded.
    expect(form.get("project")).toBe("proj-label");
  });

  it("locks the reporter field and sends submitter_email from user.email", async () => {
    const user = await openAndFill();
    // Reporter field is read-only (not user-editable).
    const reporter = screen.getByLabelText("Reporter") as HTMLInputElement;
    expect(reporter).toHaveAttribute("readonly");
    expect(reporter.value).toBe("Ada Lovelace");

    await user.click(screen.getByRole("button", { name: /send report/i }));
    const form = await getLatestFormData();
    expect(form.get("submitter_email")).toBe("ada@example.com");
    // Display name still sent as stakeholder.
    expect(form.get("stakeholder")).toBe("Ada Lovelace");
  });

  it("omits replay fields when there is no session id", async () => {
    const user = await openAndFill();
    await user.click(screen.getByRole("button", { name: /send report/i }));
    const form = await getLatestFormData();
    expect(form.get("posthog_session_id")).toBeNull();
    expect(form.get("posthog_replay_url")).toBeNull();
  });

  it("shows a non-retryable misconfig message and logs on a 403 (wrong app)", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: "project/key app mismatch" }), {
        status: 403,
        headers: { "content-type": "application/json" },
      }),
    );
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const user = await openAndFill();
    await user.click(screen.getByRole("button", { name: /send report/i }));

    // Non-retryable, setup-focused message — never a "try again".
    const alert = await screen.findByText(/misconfigured for this app/i);
    expect(alert).toBeInTheDocument();
    expect(screen.queryByText(/try again/i)).toBeNull();
    // Still not treated as success.
    expect(screen.queryByText(/report sent/i)).toBeNull();

    // Logged for developer visibility, mentioning 403 / misconfiguration.
    expect(errorSpy).toHaveBeenCalled();
    const logged = errorSpy.mock.calls.map((c) => c.join(" ")).join("\n");
    expect(logged).toMatch(/403/);
    expect(logged).toMatch(/misconfigured/i);
    errorSpy.mockRestore();
  });

  it("reuses the idempotency key across a retry and never surfaces a Base Camp link", async () => {
    // First attempt fails (500, retryable), second succeeds.
    fetchMock
      .mockResolvedValueOnce(new Response("", { status: 500 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: "REF-2" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );

    const user = await openAndFill();
    await user.click(screen.getByRole("button", { name: /send report/i }));
    await screen.findByText(/could not send/i);

    // Retry.
    await user.click(screen.getByRole("button", { name: /send report/i }));
    await screen.findByText(/report sent/i);

    const firstKey = (
      fetchMock.mock.calls[0]?.[1]?.body as FormData
    ).get("idempotency_key");
    const secondKey = (
      fetchMock.mock.calls[1]?.[1]?.body as FormData
    ).get("idempotency_key");
    expect(firstKey).toBeTruthy();
    expect(secondKey).toBe(firstKey);
  });
});
