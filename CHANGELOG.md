# Changelog

All notable changes to `@relay-build/bug-reporter` are documented here. This
project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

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
