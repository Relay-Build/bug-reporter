# Changelog

All notable changes to `@relay-build/bug-reporter` are documented here. This
project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.2.0] - 2026-08-17

Stable, server-stamped reporter identity via `submitter_email`.

### Added

- Outbound `submitter_email` field — the stable reporter key. Base Camp dedupes
  submitters by it, enriches a name-only record when it arrives, and auto-links
  to a matching portal contact. The `stakeholder` name is kept for display.
- `getReporter` may now return `{ email, name? }` (a `ReporterIdentity`) in
  addition to the legacy name-only string. The route stamps the trusted
  `submitter_email` and `stakeholder` from it, overwriting the client values;
  a bare-string return stays fully backward-compatible.
- `submitter_email` is normalized (trim + lower-case) and shape-checked; a
  present-but-malformed client value is rejected with `400`.

### Changed

- The Reporter field in the widget is now **read-only** (shows `user.name` and
  `user.email`). Identity comes from the signed-in account, not free text, so a
  person can no longer be recorded under several typed name variants.
- With no trusted email available (e.g. `getReporter` omitted or name-only),
  the route falls back to the client `user.email` and omits `submitter_email`
  entirely when there is none (degrade, not fail-closed).

### Consumer migration

- Update `getReporter` to return `{ email: user.email, name: displayName }`.
- Ensure `user.email` is passed to `<BugReporter>` (already the case in Leopard).
- Repoint the pinned dependency `#v0.1.0` → `#v0.2.0` and refresh the lockfile.

## [0.1.0] - 2026-08-07

Initial release of the reusable, client-agnostic bug reporter.

### Added

- Client `<BugReporter>` component that portals a scoped `.rbbr-root` (trigger +
  panel) to `document.body`, with focus trap, Escape close, focus restoration,
  keyboard-operable severity, and manual drag/drop + multi-file image attach.
- Server `createBugReportRoute()` route factory: raw-body cap, multipart
  validation, trusted-reporter stamping via `getReporter`, outbound FormData
  rebuild, and a pure server-to-server transport with bounded timeout and safe
  error mapping (upstream 400/401/413 passthrough; timeout → 504; network / bad
  JSON / bad shape / unexpected → 502).
- Terminal, non-retryable handling of upstream `403` (project/key app
  mismatch): surfaced distinctly rather than as a transient `502`, with a
  setup-focused client message and a `console.error` for integration
  visibility.
- PostHog replay integration without importing `posthog-js`: SDK-preferred
  replay URL with a `try/catch` hand-built fallback that degrades to `t=0`, and
  graceful omission of replay fields when recording is off or no session exists.
- Manual image processing (`createImageBitmap` with `imageOrientation:
  "from-image"`, downscale to ~1600px, JPEG ~0.8, iterative budget reduction).
- Severity-only `bug_reported` analytics (never sends the report title).
- Diagnostic context appended once as a delimited block in `details`;
  `page_url` sent as its own field.
- Dual-entry tsup build (`splitting: false`), committed `dist/`, types-first
  export map with `.d.mts`/`.d.cts`, and a bundled scoped stylesheet.
- Enforcement: `check:dist` (`"use client"` present in client / absent in
  server, export-target existence, no stale artifacts) and `guards`
  (client-agnostic + no `posthog-js` / `html2canvas`).
- Full Vitest suite, a local mock ingest (helper + standalone server), and a
  static CSS scope test.

[0.1.0]: https://github.com/Relay-Build/bug-reporter/releases/tag/v0.1.0
