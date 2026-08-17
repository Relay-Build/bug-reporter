import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";

import { LIMITS, SEVERITIES, type Severity } from "../shared/types.js";
import { captureDiagnosticContext, type DiagnosticContext } from "./context.js";
import { processFiles, type ProcessedImage } from "./image-processing.js";
import { captureBugReported, resolveReplayFields } from "./posthog.js";
import { buildSubmissionForm, submitReport } from "./request.js";
import "./bug-reporter.css";

export type BugReporterProps = {
  user: { name: string; email?: string };
  endpoint?: string;
  project?: string;
  posthogProjectId: string | number;
  posthogHost?: string;
  getSessionId?: () => string | null | undefined;
  enabled?: boolean;
  appVersion?: string;
  position?: "bottom-right" | "bottom-left";
  theme?: "light" | "dark" | "system";
};

const DEFAULT_ENDPOINT = "/api/bug-report";
const DEFAULT_POSTHOG_HOST = "https://us.posthog.com";

const SEVERITY_HINTS: Record<Severity, string> = {
  P0: "need now",
  P1: "need soon",
  P2: "nice to fix",
};

type Phase = "idle" | "submitting" | "success" | "error";

type PreviewImage = ProcessedImage & { objectUrl: string };

function resolveTheme(theme: "light" | "dark" | "system"): "light" | "dark" {
  if (theme !== "system") return theme;
  if (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-color-scheme: dark)").matches
  ) {
    return "dark";
  }
  return "light";
}

export function BugReporter(props: BugReporterProps): React.ReactElement | null {
  const {
    user,
    endpoint = DEFAULT_ENDPOINT,
    project,
    posthogProjectId,
    posthogHost = DEFAULT_POSTHOG_HOST,
    getSessionId,
    enabled = true,
    appVersion,
    position = "bottom-right",
    theme = "system",
  } = props;

  // Runtime validation: posthogProjectId is required and has no default. Only
  // validated when enabled — a disabled widget must perform no work (and must
  // not throw), so a host may gate config resolution on `enabled`.
  if (
    enabled &&
    (posthogProjectId === undefined ||
      posthogProjectId === null ||
      posthogProjectId === "")
  ) {
    throw new Error(
      "[bug-reporter] posthogProjectId is required and has no default.",
    );
  }

  const [mounted, setMounted] = useState(false);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    setMounted(true);
    return () => setMounted(false);
  }, []);

  if (!enabled) return null;
  // Do no DOM/portal work until after client mount.
  if (!mounted) return null;

  return (
    <BugReporterPortal
      user={user}
      endpoint={endpoint}
      project={project}
      posthogProjectId={posthogProjectId}
      posthogHost={posthogHost}
      getSessionId={getSessionId}
      appVersion={appVersion}
      position={position}
      theme={theme}
      open={open}
      setOpen={setOpen}
    />
  );
}

type PortalProps = Required<
  Pick<BugReporterProps, "endpoint" | "posthogHost" | "position" | "theme">
> &
  Pick<
    BugReporterProps,
    | "user"
    | "project"
    | "posthogProjectId"
    | "getSessionId"
    | "appVersion"
  > & {
    open: boolean;
    setOpen: (open: boolean) => void;
  };

function BugReporterPortal(props: PortalProps): React.ReactElement {
  const {
    user,
    endpoint,
    project,
    posthogProjectId,
    posthogHost,
    getSessionId,
    appVersion,
    position,
    theme,
    open,
    setOpen,
  } = props;

  const rootRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const titleInputRef = useRef<HTMLInputElement | null>(null);

  const titleId = useId();

  // Form state.
  const [title, setTitle] = useState("");
  const [details, setDetails] = useState("");
  const [severity, setSeverity] = useState<Severity>("P1");
  // Reporter identity is NOT user-editable: the display name comes from the
  // app-provided `user` prop and the stable key is `user.email`. The server
  // additionally overwrites both from the authenticated session (getReporter),
  // so the reporter cannot be spoofed regardless of the client.
  const stakeholder = user.name;
  const submitterEmail = user.email;
  const [images, setImages] = useState<PreviewImage[]>([]);
  const [fileError, setFileError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [dragover, setDragover] = useState(false);
  const [phase, setPhase] = useState<Phase>("idle");
  const [resultId, setResultId] = useState<string | undefined>(undefined);

  // Draft-scoped diagnostics + idempotency, captured on open.
  const contextRef = useRef<DiagnosticContext | null>(null);
  const replayRef = useRef<ReturnType<typeof resolveReplayFields>>(undefined);
  const pageUrlRef = useRef<string | undefined>(undefined);
  const idempotencyKeyRef = useRef<string | null>(null);
  const inFlightRef = useRef(false);

  const resolvedTheme = useMemo(() => resolveTheme(theme), [theme]);

  const newDraft = useCallback(() => {
    idempotencyKeyRef.current =
      typeof crypto !== "undefined" && "randomUUID" in crypto
        ? crypto.randomUUID()
        : `${Date.now()}-${Math.round(Math.random() * 1e9)}`;
    contextRef.current = captureDiagnosticContext(appVersion);
    pageUrlRef.current =
      typeof window !== "undefined" ? window.location.href : undefined;
    replayRef.current = resolveReplayFields({
      posthogProjectId,
      posthogHost,
      getSessionId,
    });
  }, [appVersion, getSessionId, posthogHost, posthogProjectId]);

  const openPanel = useCallback(() => {
    setTitle("");
    setDetails("");
    setSeverity("P1");
    revokePreviews(images);
    setImages([]);
    setFileError(null);
    setFormError(null);
    setPhase("idle");
    setResultId(undefined);
    newDraft();
    setOpen(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [newDraft, setOpen, user.name]);

  const closePanel = useCallback(() => {
    setOpen(false);
    // Restore focus to the trigger.
    triggerRef.current?.focus();
  }, [setOpen]);

  // Initial focus when the panel opens.
  useEffect(() => {
    if (open) {
      titleInputRef.current?.focus();
    }
  }, [open]);

  // Escape to close + focus trap.
  useEffect(() => {
    if (!open) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.preventDefault();
        closePanel();
        return;
      }
      if (e.key === "Tab") {
        trapFocus(e, panelRef.current);
      }
    }
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [open, closePanel]);

  // Clean up object URLs on unmount.
  useEffect(() => {
    return () => revokePreviews(images);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleFiles = useCallback(
    async (fileList: FileList | File[]) => {
      setFileError(null);
      const incoming = Array.from(fileList);
      const onlyImages = incoming.filter((f) => f.type.startsWith("image/"));
      if (onlyImages.length !== incoming.length) {
        setFileError("Only image attachments are supported.");
      }
      const combinedCount = images.length + onlyImages.length;
      if (combinedCount > LIMITS.MAX_FILES) {
        setFileError(`At most ${LIMITS.MAX_FILES} attachments are allowed.`);
        return;
      }
      try {
        const processed = await processFiles(onlyImages);
        const previews: PreviewImage[] = processed.map((p) => ({
          ...p,
          objectUrl: URL.createObjectURL(p.blob),
        }));
        setImages((prev) => [...prev, ...previews]);
      } catch (err) {
        setFileError(
          err instanceof Error ? err.message : "Could not process images.",
        );
      }
    },
    [images.length],
  );

  const removeImage = useCallback((index: number) => {
    setImages((prev) => {
      const next = [...prev];
      const [removed] = next.splice(index, 1);
      if (removed) URL.revokeObjectURL(removed.objectUrl);
      return next;
    });
  }, []);

  const canSubmit =
    title.trim().length > 0 &&
    details.trim().length > 0 &&
    stakeholder.trim().length > 0 &&
    phase !== "submitting";

  const submit = useCallback(async () => {
    if (!canSubmit) {
      setFormError("Title, details, and reporter are required.");
      return;
    }
    // Guard against duplicate submission while a request is in flight.
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setFormError(null);
    setPhase("submitting");

    // Preserve the idempotency key across retries; only openPanel resets it.
    const idempotencyKey = idempotencyKeyRef.current ?? "";
    const context = contextRef.current ?? captureDiagnosticContext(appVersion);

    // Analytics: severity only. Never the title/details/reporter/urls.
    captureBugReported(severity);

    const form = buildSubmissionForm({
      title,
      userDetails: details,
      severity,
      stakeholder,
      submitterEmail,
      idempotencyKey,
      context,
      pageUrl: pageUrlRef.current,
      project,
      replay: replayRef.current,
      images,
    });

    try {
      const result = await submitReport(endpoint, form);
      if (result.ok) {
        setResultId(result.id);
        setPhase("success");
      } else if (result.status === 403) {
        // 403 = the project label / ingest key do not match this app (Base
        // Camp's "wrong app" cross-check). This is a setup-time
        // misconfiguration that a correctly configured production app should
        // never hit; retrying will never succeed. Log it so a developer
        // notices during integration.
        console.error(
          "[bug-reporter] Bug report endpoint returned 403: this app is " +
            "misconfigured (the project label or ingest key does not match " +
            "this app). A correctly configured app should never see this. " +
            "Retrying will not help — fix the project/key configuration.",
        );
        setPhase("error");
        setFormError(
          "Bug reporting is misconfigured for this app (wrong project or " +
            "key). Please contact the developers — retrying will not help.",
        );
      } else {
        setPhase("error");
        setFormError(
          result.retryable
            ? "Could not send the report. Please try again."
            : "The report was rejected. Please review and try again.",
        );
      }
    } finally {
      inFlightRef.current = false;
    }
  }, [
    appVersion,
    canSubmit,
    details,
    endpoint,
    images,
    phase,
    project,
    severity,
    stakeholder,
    submitterEmail,
    title,
  ]);

  return createPortal(
    <div
      ref={rootRef}
      className="rbbr-root"
      data-theme={resolvedTheme}
      data-position={position}
    >
      <button
        ref={triggerRef}
        type="button"
        className="rbbr-trigger"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={open ? closePanel : openPanel}
      >
        <span aria-hidden="true">🐞</span>
        <span>Report a bug</span>
      </button>

      {open && (
        <>
          <div className="rbbr-backdrop" onClick={closePanel} aria-hidden="true" />
          <div
            ref={panelRef}
            className="rbbr-panel"
            role="dialog"
            aria-modal="true"
            aria-labelledby={titleId}
          >
            {phase === "success" ? (
              <div className="rbbr-field">
                <h2 id={titleId} className="rbbr-title">
                  Report sent
                </h2>
                <p className="rbbr-status">
                  Thanks — your report was sent
                  {resultId ? ` (reference ${resultId})` : ""}.
                </p>
                <div className="rbbr-actions">
                  <button
                    type="button"
                    className="rbbr-submit"
                    onClick={closePanel}
                  >
                    Close
                  </button>
                </div>
              </div>
            ) : (
              <>
                <div className="rbbr-header">
                  <h2 id={titleId} className="rbbr-title">
                    Report a bug
                  </h2>
                  <button
                    type="button"
                    className="rbbr-close"
                    aria-label="Close"
                    onClick={closePanel}
                  >
                    ×
                  </button>
                </div>

                <div className="rbbr-field">
                  <label className="rbbr-label" htmlFor={`${titleId}-title`}>
                    Title
                  </label>
                  <input
                    ref={titleInputRef}
                    id={`${titleId}-title`}
                    className="rbbr-input"
                    value={title}
                    maxLength={LIMITS.MAX_TITLE_LEN}
                    onChange={(e) => setTitle(e.target.value)}
                  />
                </div>

                <div className="rbbr-field">
                  <label className="rbbr-label" htmlFor={`${titleId}-details`}>
                    Details
                  </label>
                  <textarea
                    id={`${titleId}-details`}
                    className="rbbr-textarea"
                    value={details}
                    onChange={(e) => setDetails(e.target.value)}
                  />
                </div>

                <div className="rbbr-field">
                  <span className="rbbr-label" id={`${titleId}-sev`}>
                    Severity
                  </span>
                  <div
                    className="rbbr-severity"
                    role="radiogroup"
                    aria-labelledby={`${titleId}-sev`}
                  >
                    {SEVERITIES.map((s) => (
                      <button
                        key={s}
                        type="button"
                        role="radio"
                        aria-checked={severity === s}
                        tabIndex={severity === s ? 0 : -1}
                        className="rbbr-severity-option"
                        data-selected={severity === s}
                        onClick={() => setSeverity(s)}
                        onKeyDown={(e) => onSeverityKeyDown(e, s, setSeverity)}
                      >
                        <span className="rbbr-severity-code">{s}</span>
                        <span className="rbbr-severity-hint">
                          {SEVERITY_HINTS[s]}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>

                <div className="rbbr-field">
                  <label
                    className="rbbr-label"
                    htmlFor={`${titleId}-reporter`}
                  >
                    Reporter
                  </label>
                  {/* Locked: identity comes from the signed-in account, not a
                      free-text field, so reports attribute to one stable person. */}
                  <input
                    id={`${titleId}-reporter`}
                    className="rbbr-input"
                    value={stakeholder}
                    readOnly
                    aria-readonly="true"
                    tabIndex={-1}
                  />
                  {submitterEmail ? (
                    <span className="rbbr-severity-hint">
                      Reporting as {submitterEmail}
                    </span>
                  ) : null}
                </div>

                <div className="rbbr-field">
                  <span className="rbbr-label">Attachments</span>
                  <label
                    className="rbbr-dropzone"
                    data-dragover={dragover}
                    onDragOver={(e) => {
                      e.preventDefault();
                      setDragover(true);
                    }}
                    onDragLeave={() => setDragover(false)}
                    onDrop={(e) => {
                      e.preventDefault();
                      setDragover(false);
                      void handleFiles(e.dataTransfer.files);
                    }}
                  >
                    <span>Drag images here or click to choose</span>
                    <span className="rbbr-severity-hint">
                      Up to 5 images, compressed automatically
                    </span>
                    <input
                      className="rbbr-visually-hidden"
                      type="file"
                      accept="image/*"
                      multiple
                      onChange={(e) => {
                        if (e.target.files) void handleFiles(e.target.files);
                        e.target.value = "";
                      }}
                    />
                  </label>
                  {fileError && <p className="rbbr-error">{fileError}</p>}
                  {images.length > 0 && (
                    <ul className="rbbr-previews">
                      {images.map((img, i) => (
                        <li key={img.objectUrl} className="rbbr-preview">
                          <img
                            className="rbbr-preview-img"
                            src={img.objectUrl}
                            alt={`Attachment ${i + 1}`}
                          />
                          <span className="rbbr-preview-size">
                            {formatBytes(img.bytes)}
                          </span>
                          <button
                            type="button"
                            className="rbbr-preview-remove"
                            aria-label={`Remove attachment ${i + 1}`}
                            onClick={() => removeImage(i)}
                          >
                            ×
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                {formError && <p className="rbbr-error">{formError}</p>}

                <div className="rbbr-actions">
                  <button
                    type="button"
                    className="rbbr-cancel"
                    onClick={closePanel}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    className="rbbr-submit"
                    disabled={!canSubmit}
                    onClick={() => void submit()}
                  >
                    {phase === "submitting" ? "Sending…" : "Send report"}
                  </button>
                </div>
              </>
            )}
          </div>
        </>
      )}
    </div>,
    document.body,
  );
}

function onSeverityKeyDown(
  e: React.KeyboardEvent,
  current: Severity,
  setSeverity: (s: Severity) => void,
) {
  const idx = SEVERITIES.indexOf(current);
  if (e.key === "ArrowRight" || e.key === "ArrowDown") {
    e.preventDefault();
    setSeverity(SEVERITIES[(idx + 1) % SEVERITIES.length] as Severity);
  } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
    e.preventDefault();
    setSeverity(
      SEVERITIES[(idx - 1 + SEVERITIES.length) % SEVERITIES.length] as Severity,
    );
  }
}

function trapFocus(e: KeyboardEvent, container: HTMLElement | null) {
  if (!container) return;
  const focusable = container.querySelectorAll<HTMLElement>(
    'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
  );
  const visible = Array.from(focusable).filter(
    (el) => !el.hasAttribute("disabled") && el.tabIndex !== -1,
  );
  if (visible.length === 0) return;
  const first = visible[0]!;
  const last = visible[visible.length - 1]!;
  const active = document.activeElement as HTMLElement | null;
  if (e.shiftKey && active === first) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && active === last) {
    e.preventDefault();
    first.focus();
  }
}

function revokePreviews(images: { objectUrl: string }[]) {
  for (const img of images) URL.revokeObjectURL(img.objectUrl);
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
