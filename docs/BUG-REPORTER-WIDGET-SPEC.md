# Bug Reporter Widget — spec (Relay)

**Status:** spec, revised (v2). Ready to hand to a planning agent. No code yet.
**What this is:** the spec for a **reusable, client-agnostic** in-app bug reporter that Relay installs into *any* Next.js + Supabase client app. It is not built for one client. Leopard v2 is only the first / reference integration.
**Companion (the other side, already on main):** `Relay-Build/basecamp`, `docs/BUG-WIDGET-INGEST-SPEC.md` — the Base Camp schema + ingest endpoint, owned by a coworker. This side only calls its contract (§2).

**Changes in this revision (for the planning agent to fold into the plan):**
- The package is **client-agnostic**: no hardcoded client project ids, routes, or accounts. Everything client-specific is passed in as config at install time. Leopard is a reference example, not the design.
- **html2canvas / automatic viewport capture is REMOVED.** PostHog session replay is the record of "what happened." Keep **manual** multi-attach only. The widget degrades gracefully when replay is off.
- **Distribution decided:** install as a **git dependency** now (no registry); graduate to a private npm scope later. **Not** GitHub Packages.
- Style isolation added; PostHog project id is a required prop with no default.

---

## 1. Purpose + ownership

A reusable in-app "Report a bug" widget for **any** Relay Next.js + Supabase client app. A user hits a bug, fills a short form (title, details, severity, optional manual screenshots), and the report lands in Relay's Base Camp bug tracker with a **PostHog session-replay link** to the moment. Same widget, many client apps, one central codebase.

**Design principle: the package knows nothing about any client.** No client names, project ids, routes, or accounts are baked in. Every client-specific value is passed in as a prop or env at install time (the current user, the PostHog project id + host, the ingest URL + key, the feature flag, the `project` label). Adding a new client app means install + wire ~30 lines, with no change to the package.

**Ownership split:**
- **This doc / us (Relay):** the `@relay-build/bug-reporter` package (client widget + server route factory) plus the thin per-app wiring.
- **Not us (coworker, separate repo):** the Base Camp schema + ingest endpoint. We only call its contract (§2).

---

## 2. The contract we must satisfy (interface to Base Camp)

**Request** — `POST <ingest url>`, `multipart/form-data`
- Header: `x-bug-ingest-key` (server-side only; §5)
- Fields: `title`, `details`, `severity` (`P0|P1|P2`), `stakeholder` (reporter display name), `submitter_email` (optional; the stable reporter key — Base Camp dedupes submitters by it, enriches a name-only record when it later arrives, and auto-links to a portal contact with a matching email), `posthog_replay_url`, `posthog_session_id`, `idempotency_key`, `page_url` (optional), `project` (optional label; Base Camp cross-checks it, never routes on it)
- Files: `files` (0..n **manual** image attachments). Total body must stay under ~4.5 MB (Vercel serverless body limit) on each hop; compress + cap client-side.

**Response:** `200 { id, url }` (`url` is internal-only, not shown to the reporter); `401` bad key; `403` project/key app mismatch (misconfiguration; non-retryable — the request's `project` label does not match the key's app); `400` bad body; `413` over cap; duplicate `idempotency_key` returns the existing `id`.

**Account routing:** the widget never sends an account id. Base Camp resolves the client account **from the key**. Each client app ships its own key.

---

## 3. Components

### 3.1 Package `@relay-build/bug-reporter` (the reusable unit)
- **Contents:** a client React component `<BugReporter>` and a Next.js server route factory `createBugReportRoute()`, plus shared types. Zero client-specific logic.
- **Build:** light bundler (tsup). Dual export map: `.` (client) + `./server`. Peer deps: `react`, `next`. **`posthog-js` is NOT a dependency** — the widget reads the host's `window.posthog` singleton (or an injected getter). **No `html2canvas`** (auto-capture removed).
- **Styling:** ship the component CSS as a bundled asset so hosts need no Tailwind/setup, and **scope it** (a unique class prefix, or render the panel in a shadow root) so host styles and widget styles cannot bleed into each other.
- **Distribution — decided:**
  - **Now: git dependency.** Consuming apps pin the repo at a tag, e.g. `"@relay-build/bug-reporter": "github:Relay-Build/bug-reporter#v0.1.0"`. No registry. The package builds on install via a `prepare` script (or ships a committed `dist/`). Works across GitHub orgs with a repo-read deploy token / SSH key.
  - **Later: a private npm scope `@relay-build`** once several client apps consume it (clean semver, one token works in any org).
  - **Not GitHub Packages:** client apps live in each *client's* own GitHub org, so every install is cross-org, which is exactly where GitHub Packages auth is most painful.

### 3.2 Per-app wiring (the thin part each client app adds)
In each consuming app's own repo, ~30 lines:
1. Add the dependency (git URL for now).
2. Mount `<BugReporter {...config} />` in the authed layout, passing that app's `user`, PostHog project id + host, feature flag, and `project` label.
3. Add one route: `export const { POST } = createBugReportRoute({ ingestUrl, ingestKey, getReporter })`.
4. Set env: the ingest URL + key (server-only) and the flag.

This wiring lives in the app's repo (that is what installing means), not in the package repo. Keep it copy-paste small.

---

## 4. Client widget detail

**Props** (all client values injected; no defaults that assume a client):
```
type BugReporterProps = {
  user: { name: string; email?: string }
  endpoint?: string                     // default "/api/bug-report"
  project?: string                      // label passed to Base Camp's cross-check
  posthogProjectId: string | number     // REQUIRED, no default; the app passes its own
  posthogHost?: string                  // default "https://us.posthog.com"
  getSessionId?: () => string | null | undefined   // default window.posthog?.get_session_id?.()
  enabled?: boolean
  appVersion?: string
  position?: "bottom-right" | "bottom-left"
  theme?: "light" | "dark" | "system"
}
```

**UI:** a fixed bug-icon button opens an accessible panel (focus trap, Escape, focus restore) with: Title (short), Details (textarea), Severity (P0/P1/P2 labeled need-now / need-soon / nice-to-fix), Reporter (**read-only** — shows `user.name` and `user.email`; identity comes from the signed-in account, not free text, so reports attribute to one stable person), and **manual** screenshot attach (drag/drop + file picker, multiple, with previews + removal).

**No automatic screenshot.** Session replay already captures the moment, so a static auto-shot is redundant and carries needless PII. Manual attachments are user-initiated, so the user controls their contents.

**On open, capture:** session id + replay URL, page URL, viewport size, user agent, optional app version, client timestamp.

**Replay link:** prefer `window.posthog.get_session_replay_url({ withTimestamp: true })` when available (it handles the ui_host / reverse-proxy correctly); otherwise build `${posthogHost}/project/${posthogProjectId}/replay/${sessionId}?t=${offsetSeconds}` from config. **Graceful degrade:** if there is no session id / recording (replay off or sampled out), skip the replay fields and still send the report + attachments. Never hard-depend on a recording existing.

**Diagnostic context** (viewport / UA / app version / timestamp): the contract has no fields for these, so append them as a clearly delimited block at the end of `details` (e.g. under a `--- context ---` line). `page_url` is a real field. Base Camp could take a structured context blob later if the team wants `details` kept clean.

**Screenshots:** compress manual images client-side (downscale to ~1600px max edge, JPEG ~0.8), cap count + total body under the ~4.5 MB limit (§2).

**On submit:** attach an `idempotency_key` (one per draft, preserved across retries), disable the button while sending, fire `window.posthog?.capture('bug_reported', { title, severity })`, and POST same-origin multipart to `endpoint`. Success shows a **"report sent" confirmation** (optionally the returned `id`), never a Base Camp link. Retryable error on failure.

---

## 5. Server proxy route detail (`createBugReportRoute`)

Returns a Next `{ POST }` handler. Config `{ ingestUrl, ingestKey, getReporter? }`. It:
- reads the body with a byte cap before parsing (reject oversized → `413`),
- validates the payload (title/details/severity present, file count + size caps, image MIME),
- **stamps the trusted reporter server-side** via `getReporter()`, which returns `{ email, name? }` (or a legacy name-only string). The trusted `submitter_email` (stable key) and `stakeholder` (display name) overwrite the client values; the client values are a display/degrade fallback only,
- **rebuilds the outbound FormData** (drops unknown fields, guarantees the trusted stakeholder + submitter_email),
- forwards it to `ingestUrl` with the `x-bug-ingest-key` header via a pure transport that takes the key as an explicit argument (bounded timeout; map upstream 400/401/413 through, and network/timeout/bad-JSON to safe 502/504),
- returns Base Camp's `{ id, url }`.

`runtime = "nodejs"`. The key is read only here, never in the browser bundle. The route relies on the host app's auth middleware so only authenticated users can submit. Never log payloads, attachments, reporter fields, or the key.

---

## 6. Reference integration: Leopard v2 (worked example, NOT the design)

The first consumer, shown so the pattern is concrete. Every other client app does the equivalent, passing its own values. **Repo-path note:** the standalone `leopard-eng/leopard` repo root is flattened to `src/...` (earlier `app/src/...` paths were from a nested tree); target the real repo-relative paths.

- Mount `<BugReporter>` in `src/app/(app)/layout.tsx` as a `"use client"` sibling to `<AppSidebar>`, prop-drilled `user` (display name via the existing `deriveDisplayName`), passing `posthogProjectId={535632}`, Leopard's flag, and its `project` label.
- Proxy route `src/app/api/bug-report/route.ts` via `createBugReportRoute`, `getReporter` wired to `getCurrentUser()` (`src/lib/auth/session.ts`).
- Env: `BASECAMP_INGEST_URL`, `BASECAMP_INGEST_KEY` (server-only); an install token / deploy key for the git dep in Vercel build env.
- Toggle: PostHog feature flag `bug-reporter` (read via the existing posthog-js singleton); fallback `NEXT_PUBLIC_BUG_REPORTER_ENABLED`.
- Reuse: `getCurrentUser` + prop-drill; the `server-only` + arg-injected-secret transport pattern (`lib/slack-client.ts` + `lib/server-only/slack.ts`); the PostHog singleton (`instrumentation-client.ts`, replay on); `scrubPII` (`lib/sentry-scrub.ts`) for any forwarded error context.

`535632` and every other value here are **Leopard's**, passed in by Leopard. They do not live in the package.

---

## 7. Security + privacy

- Ingest key server-only; verify it is absent from the built client bundle (grep `.next`).
- Widget → our proxy is same-origin; proxy → Base Camp is server-to-server. No browser-to-Base-Camp cross-origin.
- With auto-capture removed, the only images are **user-initiated** manual attachments, so the reporter controls any PII in them. Session replay's PII posture is a per-client PostHog config, out of this widget's scope.
- Style scoping (§3.1) so the widget cannot leak into or absorb host styles.

---

## 8. Open questions / decisions

Mostly resolved this revision. Remaining:
1. Package identity `@relay-build/bug-reporter` + repo-read access for consuming apps (a deploy token / PAT that can read the Relay-Build repo from the client's org). — Kevin.
2. Confirm one real replay link opens correctly for a given client project + jump-to-timestamp accuracy (light check; the `get_session_replay_url` path removes the need to guess the URL format). — Kevin.
3. The Base Camp canonical `project` label per client. — coworker.
4. Launch gating: the PostHog flag is authoritative, the `NEXT_PUBLIC_` boolean is only a pre-flag fallback; start the flag off. — Kevin.

Resolved: client-agnostic (no baked defaults), distribution (git-dep now / npm later), auto-capture removed, style isolation, `posthogProjectId` required.

---

## 9. Build order

1. **Package:** scaffold + build boundary → server route factory + transport → client widget → tests + a mock ingest → tag `v0.1.0` (the git-dep reference). Fully unit-testable without the live Base Camp endpoint.
2. **Per-app:** install (git dep), wire the ~30 lines (the Leopard reference integration in §6 first), env, flag.
3. **Live end-to-end** once the coworker's ingest endpoint is up.

The package repo and each client app are separately reviewable units.

---

## 10. Verification / acceptance

- Package builds; **`posthog-js` and `html2canvas` are absent** from the bundle; the panel's styles are scoped (no host bleed).
- Route factory: payload validation, trusted-reporter stamping, key forwarding, error mapping (400/401/413/timeout/network/bad-JSON/bad-shape). Mock ingest dedupes on the idempotency key.
- Widget: hidden when disabled; manual multi-attach + removal + compression; graceful degrade when there is no replay; success confirmation (no Base Camp link); idempotency preserved across retries.
- Install check: the git dependency resolves + builds in a consuming app's install.
- Secret-leak: `BASECAMP_INGEST_KEY` / `x-bug-ingest-key` / the literal key value are absent from `.next` output + source maps.
- Reporter is stamped server-side even if the client field is altered; the ingest header appears only on the server-to-server hop.

---

## 11. Out of scope

The Base Camp schema + ingest endpoint (coworker; `docs/BUG-WIDGET-INGEST-SPEC.md`). Company/candidate portals (v1 is the internal/team surface). We depend on the ingest contract (§2) for full end-to-end, but the package + its tests build against a mock first.
