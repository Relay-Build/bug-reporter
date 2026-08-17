"use client";
'use strict';

var react = require('react');
var reactDom = require('react-dom');
var jsxRuntime = require('react/jsx-runtime');

// src/client/bug-reporter.tsx

// src/shared/types.ts
var SEVERITIES = ["P0", "P1", "P2"];
var LIMITS = {
  /**
   * Conservative client-side budget for the sum of attachment bytes, leaving
   * headroom for text fields and multipart framing under the raw cap above.
   */
  ATTACHMENT_BUDGET_BYTES: 4e6,
  /** Maximum number of manual image attachments. */
  MAX_FILES: 5,
  /** Maximum edge, in pixels, for a downscaled attachment. */
  MAX_IMAGE_EDGE_PX: 1600,
  /** Initial JPEG quality; reduced iteratively to stay within budget. */
  INITIAL_JPEG_QUALITY: 0.8,
  /** Bounded field lengths for the text inputs. */
  MAX_TITLE_LEN: 300};
var FIELD = {
  TITLE: "title",
  DETAILS: "details",
  SEVERITY: "severity",
  STAKEHOLDER: "stakeholder",
  SUBMITTER_EMAIL: "submitter_email",
  REPLAY_URL: "posthog_replay_url",
  SESSION_ID: "posthog_session_id",
  IDEMPOTENCY_KEY: "idempotency_key",
  PAGE_URL: "page_url",
  PROJECT: "project",
  FILES: "files"
};

// src/client/context.ts
var BLOCK_START = "--- bug reporter context ---";
var BLOCK_END = "--- end bug reporter context ---";
function captureDiagnosticContext(appVersion, now = /* @__PURE__ */ new Date()) {
  const width = typeof window !== "undefined" ? window.innerWidth : 0;
  const height = typeof window !== "undefined" ? window.innerHeight : 0;
  const ua = typeof navigator !== "undefined" && navigator.userAgent ? navigator.userAgent : "";
  return {
    viewport: `${width}x${height}`,
    userAgent: ua,
    appVersion,
    clientTimestamp: now.toISOString()
  };
}
function buildDetailsWithContext(userDetails, context) {
  const lines = [BLOCK_START];
  lines.push(`viewport: ${context.viewport}`);
  lines.push(`user agent: ${context.userAgent}`);
  if (context.appVersion !== void 0 && context.appVersion !== "") {
    lines.push(`app version: ${context.appVersion}`);
  }
  lines.push(`client timestamp: ${context.clientTimestamp}`);
  lines.push(BLOCK_END);
  return `${userDetails}

${lines.join("\n")}`;
}

// src/client/image-processing.ts
function supportsImageBitmap() {
  return typeof createImageBitmap === "function";
}
async function decodeImage(file) {
  if (supportsImageBitmap()) {
    try {
      const bitmap = await createImageBitmap(file, {
        imageOrientation: "from-image"
      });
      return {
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        close: () => bitmap.close?.()
      };
    } catch {
    }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = await loadImageElement(url);
    return {
      source: img,
      width: img.naturalWidth,
      height: img.naturalHeight,
      close: () => {
      }
    };
  } catch (err) {
    URL.revokeObjectURL(url);
    throw err;
  }
}
function loadImageElement(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("could not decode image"));
    img.src = url;
  });
}
function fitWithin(width, height, maxEdge) {
  const longest = Math.max(width, height);
  if (longest <= maxEdge) return { width, height };
  const scale = maxEdge / longest;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale))
  };
}
function makeCanvas(width, height) {
  if (typeof OffscreenCanvas === "function") {
    const canvas2 = new OffscreenCanvas(width, height);
    const ctx2 = canvas2.getContext("2d");
    if (!ctx2) throw new Error("no 2d context");
    return {
      ctx: ctx2,
      toBlob: (quality) => canvas2.convertToBlob({ type: "image/jpeg", quality })
    };
  }
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("no 2d context");
  return {
    ctx,
    toBlob: (quality) => new Promise((resolve, reject) => {
      canvas.toBlob(
        (blob) => blob ? resolve(blob) : reject(new Error("encode failed")),
        "image/jpeg",
        quality
      );
    })
  };
}
function renameToJpg(name) {
  const base = name.replace(/\.[^./\\]+$/, "");
  return `${base || "attachment"}.jpg`;
}
async function processImage(file, options = {}) {
  const maxEdge = options.maxEdge ?? LIMITS.MAX_IMAGE_EDGE_PX;
  const quality = options.initialQuality ?? LIMITS.INITIAL_JPEG_QUALITY;
  const decoded = await decodeImage(file);
  try {
    const target = fitWithin(decoded.width, decoded.height, maxEdge);
    const { ctx, toBlob } = makeCanvas(target.width, target.height);
    ctx.drawImage(decoded.source, 0, 0, target.width, target.height);
    const blob = await toBlob(quality);
    return {
      name: renameToJpg(file.name),
      blob,
      bytes: blob.size,
      width: target.width,
      height: target.height
    };
  } finally {
    decoded.close();
  }
}
async function processFiles(files, budgetBytes = LIMITS.ATTACHMENT_BUDGET_BYTES) {
  if (files.length > LIMITS.MAX_FILES) {
    throw new Error(`at most ${LIMITS.MAX_FILES} attachments are allowed`);
  }
  const edgeSteps = [LIMITS.MAX_IMAGE_EDGE_PX, 1280, 1024, 800, 640];
  const qualitySteps = [0.8, 0.7, 0.6, 0.5, 0.4];
  for (const maxEdge of edgeSteps) {
    for (const quality of qualitySteps) {
      const processed = await Promise.all(
        files.map((f) => processImage(f, { maxEdge, initialQuality: quality }))
      );
      const total = processed.reduce((sum, p) => sum + p.bytes, 0);
      if (total <= budgetBytes) {
        return processed;
      }
    }
  }
  throw new Error(
    "attachments exceed the total size limit after compression"
  );
}

// src/client/posthog.ts
function getSingleton() {
  return typeof window !== "undefined" ? window.posthog : void 0;
}
function resolveSessionId(getSessionId) {
  try {
    const injected = getSessionId?.();
    if (injected) return injected;
  } catch {
  }
  try {
    const fromSingleton = getSingleton()?.get_session_id?.();
    if (fromSingleton) return fromSingleton;
  } catch {
  }
  return void 0;
}
function uuidV7TimestampMs(sessionId) {
  const uuidV7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  if (!uuidV7.test(sessionId)) {
    throw new Error("not a uuidv7");
  }
  const hex = sessionId.replace(/-/g, "").slice(0, 12);
  const ms = parseInt(hex, 16);
  if (!Number.isFinite(ms)) {
    throw new Error("bad uuidv7 timestamp");
  }
  return ms;
}
function computeOffsetSeconds(sessionId, nowMs) {
  try {
    const startMs = uuidV7TimestampMs(sessionId);
    const delta = Math.floor((nowMs - startMs) / 1e3);
    if (!Number.isFinite(delta) || delta < 0) return 0;
    return delta;
  } catch {
    return 0;
  }
}
function resolveReplayFields(args) {
  const singleton = getSingleton();
  try {
    if (singleton?.sessionRecordingStarted?.() === false) {
      return void 0;
    }
  } catch {
  }
  const sessionId = resolveSessionId(args.getSessionId);
  if (!sessionId) return void 0;
  try {
    const sdkUrl = singleton?.get_session_replay_url?.({ withTimestamp: true });
    if (sdkUrl) {
      return { posthog_session_id: sessionId, posthog_replay_url: sdkUrl };
    }
  } catch {
  }
  const nowMs = args.now ? args.now() : Date.now();
  const offset = computeOffsetSeconds(sessionId, nowMs);
  const host = args.posthogHost.replace(/\/+$/, "");
  const url = `${host}/project/${args.posthogProjectId}/replay/${sessionId}?t=${offset}`;
  return { posthog_session_id: sessionId, posthog_replay_url: url };
}
function captureBugReported(severity) {
  try {
    getSingleton()?.capture?.("bug_reported", { severity });
  } catch {
  }
}

// src/client/request.ts
function buildSubmissionForm(input) {
  const form = new FormData();
  form.set(FIELD.TITLE, input.title);
  form.set(
    FIELD.DETAILS,
    buildDetailsWithContext(input.userDetails, input.context)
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
      type: img.blob.type || "image/jpeg"
    });
    form.append(FIELD.FILES, file, file.name);
  });
  return form;
}
async function submitReport(endpoint, form, fetchImpl = fetch) {
  let response;
  try {
    response = await fetchImpl(endpoint, { method: "POST", body: form });
  } catch {
    return { ok: false, status: 0, retryable: true };
  }
  if (response.ok) {
    let id;
    try {
      const data = await response.json();
      if (typeof data.id === "string") id = data.id;
    } catch {
    }
    return { ok: true, id };
  }
  const retryable = response.status >= 500 || response.status === 429;
  return { ok: false, status: response.status, retryable };
}
var DEFAULT_ENDPOINT = "/api/bug-report";
var DEFAULT_POSTHOG_HOST = "https://us.posthog.com";
var SEVERITY_HINTS = {
  P0: "need now",
  P1: "need soon",
  P2: "nice to fix"
};
function resolveTheme(theme) {
  if (theme !== "system") return theme;
  if (typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-color-scheme: dark)").matches) {
    return "dark";
  }
  return "light";
}
function BugReporter(props) {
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
    theme = "system"
  } = props;
  if (enabled && (posthogProjectId === void 0 || posthogProjectId === null || posthogProjectId === "")) {
    throw new Error(
      "[bug-reporter] posthogProjectId is required and has no default."
    );
  }
  const [mounted, setMounted] = react.useState(false);
  const [open, setOpen] = react.useState(false);
  react.useEffect(() => {
    setMounted(true);
    return () => setMounted(false);
  }, []);
  if (!enabled) return null;
  if (!mounted) return null;
  return /* @__PURE__ */ jsxRuntime.jsx(
    BugReporterPortal,
    {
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
      setOpen
    }
  );
}
function BugReporterPortal(props) {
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
    setOpen
  } = props;
  const rootRef = react.useRef(null);
  const triggerRef = react.useRef(null);
  const panelRef = react.useRef(null);
  const titleInputRef = react.useRef(null);
  const titleId = react.useId();
  const [title, setTitle] = react.useState("");
  const [details, setDetails] = react.useState("");
  const [severity, setSeverity] = react.useState("P1");
  const stakeholder = user.name;
  const submitterEmail = user.email;
  const [images, setImages] = react.useState([]);
  const [fileError, setFileError] = react.useState(null);
  const [formError, setFormError] = react.useState(null);
  const [dragover, setDragover] = react.useState(false);
  const [phase, setPhase] = react.useState("idle");
  const [resultId, setResultId] = react.useState(void 0);
  const contextRef = react.useRef(null);
  const replayRef = react.useRef(void 0);
  const pageUrlRef = react.useRef(void 0);
  const idempotencyKeyRef = react.useRef(null);
  const inFlightRef = react.useRef(false);
  const resolvedTheme = react.useMemo(() => resolveTheme(theme), [theme]);
  const newDraft = react.useCallback(() => {
    idempotencyKeyRef.current = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.round(Math.random() * 1e9)}`;
    contextRef.current = captureDiagnosticContext(appVersion);
    pageUrlRef.current = typeof window !== "undefined" ? window.location.href : void 0;
    replayRef.current = resolveReplayFields({
      posthogProjectId,
      posthogHost,
      getSessionId
    });
  }, [appVersion, getSessionId, posthogHost, posthogProjectId]);
  const openPanel = react.useCallback(() => {
    setTitle("");
    setDetails("");
    setSeverity("P1");
    revokePreviews(images);
    setImages([]);
    setFileError(null);
    setFormError(null);
    setPhase("idle");
    setResultId(void 0);
    newDraft();
    setOpen(true);
  }, [newDraft, setOpen, user.name]);
  const closePanel = react.useCallback(() => {
    setOpen(false);
    triggerRef.current?.focus();
  }, [setOpen]);
  react.useEffect(() => {
    if (open) {
      titleInputRef.current?.focus();
    }
  }, [open]);
  react.useEffect(() => {
    if (!open) return;
    function onKeyDown(e) {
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
  react.useEffect(() => {
    return () => revokePreviews(images);
  }, []);
  const handleFiles = react.useCallback(
    async (fileList) => {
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
        const previews = processed.map((p) => ({
          ...p,
          objectUrl: URL.createObjectURL(p.blob)
        }));
        setImages((prev) => [...prev, ...previews]);
      } catch (err) {
        setFileError(
          err instanceof Error ? err.message : "Could not process images."
        );
      }
    },
    [images.length]
  );
  const removeImage = react.useCallback((index) => {
    setImages((prev) => {
      const next = [...prev];
      const [removed] = next.splice(index, 1);
      if (removed) URL.revokeObjectURL(removed.objectUrl);
      return next;
    });
  }, []);
  const canSubmit = title.trim().length > 0 && details.trim().length > 0 && stakeholder.trim().length > 0 && phase !== "submitting";
  const submit = react.useCallback(async () => {
    if (!canSubmit) {
      setFormError("Title, details, and reporter are required.");
      return;
    }
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setFormError(null);
    setPhase("submitting");
    const idempotencyKey = idempotencyKeyRef.current ?? "";
    const context = contextRef.current ?? captureDiagnosticContext(appVersion);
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
      images
    });
    try {
      const result = await submitReport(endpoint, form);
      if (result.ok) {
        setResultId(result.id);
        setPhase("success");
      } else if (result.status === 403) {
        console.error(
          "[bug-reporter] Bug report endpoint returned 403: this app is misconfigured (the project label or ingest key does not match this app). A correctly configured app should never see this. Retrying will not help \u2014 fix the project/key configuration."
        );
        setPhase("error");
        setFormError(
          "Bug reporting is misconfigured for this app (wrong project or key). Please contact the developers \u2014 retrying will not help."
        );
      } else {
        setPhase("error");
        setFormError(
          result.retryable ? "Could not send the report. Please try again." : "The report was rejected. Please review and try again."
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
    title
  ]);
  return reactDom.createPortal(
    /* @__PURE__ */ jsxRuntime.jsxs(
      "div",
      {
        ref: rootRef,
        className: "rbbr-root",
        "data-theme": resolvedTheme,
        "data-position": position,
        children: [
          /* @__PURE__ */ jsxRuntime.jsxs(
            "button",
            {
              ref: triggerRef,
              type: "button",
              className: "rbbr-trigger",
              "aria-haspopup": "dialog",
              "aria-expanded": open,
              onClick: open ? closePanel : openPanel,
              children: [
                /* @__PURE__ */ jsxRuntime.jsx("span", { "aria-hidden": "true", children: "\u{1F41E}" }),
                /* @__PURE__ */ jsxRuntime.jsx("span", { children: "Report a bug" })
              ]
            }
          ),
          open && /* @__PURE__ */ jsxRuntime.jsxs(jsxRuntime.Fragment, { children: [
            /* @__PURE__ */ jsxRuntime.jsx("div", { className: "rbbr-backdrop", onClick: closePanel, "aria-hidden": "true" }),
            /* @__PURE__ */ jsxRuntime.jsx(
              "div",
              {
                ref: panelRef,
                className: "rbbr-panel",
                role: "dialog",
                "aria-modal": "true",
                "aria-labelledby": titleId,
                children: phase === "success" ? /* @__PURE__ */ jsxRuntime.jsxs("div", { className: "rbbr-field", children: [
                  /* @__PURE__ */ jsxRuntime.jsx("h2", { id: titleId, className: "rbbr-title", children: "Report sent" }),
                  /* @__PURE__ */ jsxRuntime.jsxs("p", { className: "rbbr-status", children: [
                    "Thanks \u2014 your report was sent",
                    resultId ? ` (reference ${resultId})` : "",
                    "."
                  ] }),
                  /* @__PURE__ */ jsxRuntime.jsx("div", { className: "rbbr-actions", children: /* @__PURE__ */ jsxRuntime.jsx(
                    "button",
                    {
                      type: "button",
                      className: "rbbr-submit",
                      onClick: closePanel,
                      children: "Close"
                    }
                  ) })
                ] }) : /* @__PURE__ */ jsxRuntime.jsxs(jsxRuntime.Fragment, { children: [
                  /* @__PURE__ */ jsxRuntime.jsxs("div", { className: "rbbr-header", children: [
                    /* @__PURE__ */ jsxRuntime.jsx("h2", { id: titleId, className: "rbbr-title", children: "Report a bug" }),
                    /* @__PURE__ */ jsxRuntime.jsx(
                      "button",
                      {
                        type: "button",
                        className: "rbbr-close",
                        "aria-label": "Close",
                        onClick: closePanel,
                        children: "\xD7"
                      }
                    )
                  ] }),
                  /* @__PURE__ */ jsxRuntime.jsxs("div", { className: "rbbr-field", children: [
                    /* @__PURE__ */ jsxRuntime.jsx("label", { className: "rbbr-label", htmlFor: `${titleId}-title`, children: "Title" }),
                    /* @__PURE__ */ jsxRuntime.jsx(
                      "input",
                      {
                        ref: titleInputRef,
                        id: `${titleId}-title`,
                        className: "rbbr-input",
                        value: title,
                        maxLength: LIMITS.MAX_TITLE_LEN,
                        onChange: (e) => setTitle(e.target.value)
                      }
                    )
                  ] }),
                  /* @__PURE__ */ jsxRuntime.jsxs("div", { className: "rbbr-field", children: [
                    /* @__PURE__ */ jsxRuntime.jsx("label", { className: "rbbr-label", htmlFor: `${titleId}-details`, children: "Details" }),
                    /* @__PURE__ */ jsxRuntime.jsx(
                      "textarea",
                      {
                        id: `${titleId}-details`,
                        className: "rbbr-textarea",
                        value: details,
                        onChange: (e) => setDetails(e.target.value)
                      }
                    )
                  ] }),
                  /* @__PURE__ */ jsxRuntime.jsxs("div", { className: "rbbr-field", children: [
                    /* @__PURE__ */ jsxRuntime.jsx("span", { className: "rbbr-label", id: `${titleId}-sev`, children: "Severity" }),
                    /* @__PURE__ */ jsxRuntime.jsx(
                      "div",
                      {
                        className: "rbbr-severity",
                        role: "radiogroup",
                        "aria-labelledby": `${titleId}-sev`,
                        children: SEVERITIES.map((s) => /* @__PURE__ */ jsxRuntime.jsxs(
                          "button",
                          {
                            type: "button",
                            role: "radio",
                            "aria-checked": severity === s,
                            tabIndex: severity === s ? 0 : -1,
                            className: "rbbr-severity-option",
                            "data-selected": severity === s,
                            onClick: () => setSeverity(s),
                            onKeyDown: (e) => onSeverityKeyDown(e, s, setSeverity),
                            children: [
                              /* @__PURE__ */ jsxRuntime.jsx("span", { className: "rbbr-severity-code", children: s }),
                              /* @__PURE__ */ jsxRuntime.jsx("span", { className: "rbbr-severity-hint", children: SEVERITY_HINTS[s] })
                            ]
                          },
                          s
                        ))
                      }
                    )
                  ] }),
                  /* @__PURE__ */ jsxRuntime.jsxs("div", { className: "rbbr-field", children: [
                    /* @__PURE__ */ jsxRuntime.jsx(
                      "label",
                      {
                        className: "rbbr-label",
                        htmlFor: `${titleId}-reporter`,
                        children: "Reporter"
                      }
                    ),
                    /* @__PURE__ */ jsxRuntime.jsx(
                      "input",
                      {
                        id: `${titleId}-reporter`,
                        className: "rbbr-input",
                        value: stakeholder,
                        readOnly: true,
                        "aria-readonly": "true",
                        tabIndex: -1
                      }
                    ),
                    submitterEmail ? /* @__PURE__ */ jsxRuntime.jsxs("span", { className: "rbbr-severity-hint", children: [
                      "Reporting as ",
                      submitterEmail
                    ] }) : null
                  ] }),
                  /* @__PURE__ */ jsxRuntime.jsxs("div", { className: "rbbr-field", children: [
                    /* @__PURE__ */ jsxRuntime.jsx("span", { className: "rbbr-label", children: "Attachments" }),
                    /* @__PURE__ */ jsxRuntime.jsxs(
                      "label",
                      {
                        className: "rbbr-dropzone",
                        "data-dragover": dragover,
                        onDragOver: (e) => {
                          e.preventDefault();
                          setDragover(true);
                        },
                        onDragLeave: () => setDragover(false),
                        onDrop: (e) => {
                          e.preventDefault();
                          setDragover(false);
                          void handleFiles(e.dataTransfer.files);
                        },
                        children: [
                          /* @__PURE__ */ jsxRuntime.jsx("span", { children: "Drag images here or click to choose" }),
                          /* @__PURE__ */ jsxRuntime.jsx("span", { className: "rbbr-severity-hint", children: "Up to 5 images, compressed automatically" }),
                          /* @__PURE__ */ jsxRuntime.jsx(
                            "input",
                            {
                              className: "rbbr-visually-hidden",
                              type: "file",
                              accept: "image/*",
                              multiple: true,
                              onChange: (e) => {
                                if (e.target.files) void handleFiles(e.target.files);
                                e.target.value = "";
                              }
                            }
                          )
                        ]
                      }
                    ),
                    fileError && /* @__PURE__ */ jsxRuntime.jsx("p", { className: "rbbr-error", children: fileError }),
                    images.length > 0 && /* @__PURE__ */ jsxRuntime.jsx("ul", { className: "rbbr-previews", children: images.map((img, i) => /* @__PURE__ */ jsxRuntime.jsxs("li", { className: "rbbr-preview", children: [
                      /* @__PURE__ */ jsxRuntime.jsx(
                        "img",
                        {
                          className: "rbbr-preview-img",
                          src: img.objectUrl,
                          alt: `Attachment ${i + 1}`
                        }
                      ),
                      /* @__PURE__ */ jsxRuntime.jsx("span", { className: "rbbr-preview-size", children: formatBytes(img.bytes) }),
                      /* @__PURE__ */ jsxRuntime.jsx(
                        "button",
                        {
                          type: "button",
                          className: "rbbr-preview-remove",
                          "aria-label": `Remove attachment ${i + 1}`,
                          onClick: () => removeImage(i),
                          children: "\xD7"
                        }
                      )
                    ] }, img.objectUrl)) })
                  ] }),
                  formError && /* @__PURE__ */ jsxRuntime.jsx("p", { className: "rbbr-error", children: formError }),
                  /* @__PURE__ */ jsxRuntime.jsxs("div", { className: "rbbr-actions", children: [
                    /* @__PURE__ */ jsxRuntime.jsx(
                      "button",
                      {
                        type: "button",
                        className: "rbbr-cancel",
                        onClick: closePanel,
                        children: "Cancel"
                      }
                    ),
                    /* @__PURE__ */ jsxRuntime.jsx(
                      "button",
                      {
                        type: "button",
                        className: "rbbr-submit",
                        disabled: !canSubmit,
                        onClick: () => void submit(),
                        children: phase === "submitting" ? "Sending\u2026" : "Send report"
                      }
                    )
                  ] })
                ] })
              }
            )
          ] })
        ]
      }
    ),
    document.body
  );
}
function onSeverityKeyDown(e, current, setSeverity) {
  const idx = SEVERITIES.indexOf(current);
  if (e.key === "ArrowRight" || e.key === "ArrowDown") {
    e.preventDefault();
    setSeverity(SEVERITIES[(idx + 1) % SEVERITIES.length]);
  } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
    e.preventDefault();
    setSeverity(
      SEVERITIES[(idx - 1 + SEVERITIES.length) % SEVERITIES.length]
    );
  }
}
function trapFocus(e, container) {
  if (!container) return;
  const focusable = container.querySelectorAll(
    'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
  );
  const visible = Array.from(focusable).filter(
    (el) => !el.hasAttribute("disabled") && el.tabIndex !== -1
  );
  if (visible.length === 0) return;
  const first = visible[0];
  const last = visible[visible.length - 1];
  const active = document.activeElement;
  if (e.shiftKey && active === first) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && active === last) {
    e.preventDefault();
    first.focus();
  }
}
function revokePreviews(images) {
  for (const img of images) URL.revokeObjectURL(img.objectUrl);
}
function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

exports.BugReporter = BugReporter;
exports.SEVERITIES = SEVERITIES;
