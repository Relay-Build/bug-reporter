# Bug Reporter Widget — client-side spec (Relay)

**Status:** spec, ready to hand to a planning agent. Nothing built yet.
**Audience:** a planning agent (to turn this into an implementation plan) + Kevin for review.
**Companion doc (the other side, already written + pushed):** `Relay-Build/basecamp` branch `docs/bug-widget-ingest-spec`, file `docs/BUG-WIDGET-INGEST-SPEC.md`. That covers the Base Camp schema + ingest endpoint, owned by a coworker. This doc is the client side that talks to it.

---

## 1. Purpose + ownership

Build a reusable in-app **"Report a bug"** widget that drops into any Relay Next.js + Supabase client app. First target: the **Leopard v2 team (recruiter) app**. When a user hits a bug, the widget collects a title, details, severity (P0/P1/P2), screenshots, and a **PostHog session-replay link** (a recording of the moment), and sends it to Base Camp's bug tracker so Relay can triage it.

**Ownership split:**
- **This doc / our side (Relay + Kevin):** the `@relay-build/bug-reporter` npm package (client widget + server proxy) and each client app's integration.
- **Not us (coworker, separate repo):** the Base Camp schema additions + the ingest endpoint. We only call its contract (§2).

---

## 2. The contract we must satisfy (interface to Base Camp)

The widget's job ends at producing this request; Base Camp owns everything after.

**Request** — `POST <BASECAMP_INGEST_URL>` (e.g. `/api/webhooks/bug-ingest`), `multipart/form-data`
- Header: `x-bug-ingest-key: <per-app key>` (server-side only; see §5)
- Fields: `title`, `details`, `severity` (`P0|P1|P2`), `stakeholder` (reporter name), `posthog_replay_url`, `posthog_session_id`, `idempotency_key`, `page_url` (optional), `project` (optional label; Base Camp uses it only as a cross-check, never for routing)
- Files: `files` (0..n, `image/*`). **Total body must stay under ~4.5 MB** (Vercel serverless request-body limit) on each hop (browser → our proxy → Base Camp). Compress + cap client-side.

**Response**
- `200 { id, url }`. **`url` is internal-only** (Base Camp is `@relay.build` OAuth-gated, the reporter can't open it). The widget shows a confirmation, not the link.
- `401` bad key · `400` bad body · `413` over the cap · duplicate `idempotency_key` returns the existing `id`.

**Account routing:** the widget never sends an account id. Base Camp resolves the client account **from the key**. Each client app ships its own key. The optional `project` label lets Base Camp catch a key pasted into the wrong app.

---

## 3. Components

### 3.1 Package `@relay-build/bug-reporter`
- **Distribution:** private, GitHub Packages under a Relay-owned GitHub org. Consuming apps add a scoped `.npmrc` + a read token (also in Vercel build env). This is net-new infra to stand up.
- **Build:** light bundler (tsup). Dual export map: `.` (client) + `./server` (Next route factory). Peer deps: `react`, `next`. `posthog-js` is **not** bundled (read the host singleton or accept a getter). `html2canvas-pro` (maintained fork) as a dep, **dynamically imported** so it stays out of the initial bundle.
- **Exports:** the client `<BugReporter />` (§4), the server `createBugReportRoute()` (§5), and shared types.

### 3.2 Host-app integration (Leopard first)
- Mount `<BugReporter>` in `app/src/app/(app)/layout.tsx` as a new `"use client"` sibling to `<AppSidebar>`, prop-drilled `user`.
- Add proxy route `app/src/app/api/bug-report/route.ts` via `createBugReportRoute` (§5).
- Env: `BASECAMP_INGEST_URL`, `BASECAMP_INGEST_KEY` (bare-named, server-only, never `NEXT_PUBLIC_`).
- Visibility toggle: a PostHog feature flag `bug-reporter` (flip launch on/off with no redeploy); fallback `NEXT_PUBLIC_BUG_REPORTER_ENABLED`.

---

## 4. Client widget detail

**Props:** `user: { name; email? }` (display; the server re-derives the trusted value), `endpoint?` (default `/api/bug-report`), `project?` (label passed through to Base Camp's cross-check), `posthogProjectId` + `posthogHost?` (build the replay link; Leopard project id is `535632`, one PostHog org/project today), `getSessionId?` (default `window.posthog?.get_session_id?.()`), `enabled?` (visibility gate), plus position/theme.

**UI:** a fixed-position bug-icon button → a panel with:
- **Title** (short, soft 4-5 word guidance)
- **Details** (textarea)
- **Severity** (P0/P1/P2, labeled need-now / need-soon / nice-to-fix)
- **Screenshots** (drag/drop + file picker, multiple) **plus an auto viewport capture** taken on open (html2canvas-pro, downscaled + JPEG-compressed, shown as a removable default attachment)
- **Reporter** (prefilled from `user.name`, editable plain text)

**On open:** capture `getSessionId()`, `window.location.href`, viewport size, `navigator.userAgent`, an optional app version, and a client timestamp.

**PostHog replay link:** the widget builds the URL client-side and sends both the URL and the session id. Format is `${posthogHost}/project/${posthogProjectId}/replay/${sessionId}?t=${offsetSeconds}` — **the planning agent must verify the exact format against a live replay link** (segment `replay` vs `replays`, and whether `t` is seconds or ms). Also fire `window.posthog?.capture('bug_reported', { title, severity })` at submit to pin a marker on the replay timeline.

**Screenshots:** compress each (downscale to ~1600px max edge, JPEG ~0.8) and cap count + total body under the ~4.5 MB limit (§2). Documented upgrade path if that's ever too tight: a signed-URL direct-to-bucket upload minted by the Base Camp ingest (mirrors Leopard's resume upload) instead of forwarding bytes.

**On submit:** attach an `idempotency_key`, disable the button while sending, then show a **"report sent" confirmation** (optionally the returned `id` for support reference). Do **not** show a Base Camp link. Retryable error on failure.

---

## 5. Server proxy route detail (`createBugReportRoute`)

Returns a Next `{ POST }` handler the host mounts. Config `{ ingestUrl, ingestKey, getReporter? }`. It:
- validates the payload (title/details/severity present, screenshot count + total size caps),
- **stamps the trusted `stakeholder` server-side** via `getReporter()` (wired to the host's session); the client-sent name is display fallback only, so a user can't spoof another reporter,
- forwards the multipart body to `ingestUrl` with the `x-bug-ingest-key` header, via a pure transport that takes the key as an argument,
- returns Base Camp's `{ id, url }` to the widget.
- `export const runtime = "nodejs"`. It sits behind the host app's auth middleware (Leopard `proxy.ts`), so only authenticated users can submit.

**Key stays server-side:** `BASECAMP_INGEST_KEY` is read only here, never shipped to the browser. This is the whole reason for the proxy (vs. the widget calling Base Camp directly).

---

## 6. Reuse — Leopard patterns to build on (file paths)

- **Reporter identity:** `getCurrentUser()` (`app/src/lib/auth/session.ts`, server-only, cached) prop-drilled into the layout; display name via `deriveDisplayName` (`app/src/components/app-shell/app-sidebar.tsx:28` = `nickname || fullName || email`). No client auth hook exists; follow the server-layout-passes-prop pattern.
- **Server-only secret + pure transport:** mirror `app/src/lib/slack-client.ts` (fetch + backoff, key as arg) + `app/src/lib/server-only/slack.ts` (env read + `window` guard).
- **PostHog:** already initialized as a singleton in `app/src/instrumentation-client.ts` with session recording on. `get_session_id()` available.
- **PII scrub for any forwarded error/console context:** `app/src/lib/sentry-scrub.ts` (`scrubPII`).
- **Env conventions:** `NEXT_PUBLIC_*` for browser, bare names for server secrets; no central env schema (`process.env.X!` at point of use).

---

## 7. Security + privacy

- Ingest key server-only; verify it never reaches the client bundle (grep the built `.next` output).
- Widget → our proxy is same-origin; our proxy → Base Camp is server-to-server. No browser-to-Base-Camp cross-origin.
- **PII:** Leopard's session replay + an auto viewport screenshot capture candidate PII (replay is unmasked except passwords). Every bug carries that into Base Camp. Be deliberate: Base Camp access is internal-only (their side), and the planning agent should consider whether the auto-screenshot needs any masking for the recruiter surface.

---

## 8. Open questions / decisions for the planning agent

1. Confirm the package scope `@relay-build/bug-reporter` and which Relay GitHub org owns the repo + GitHub Packages registry.
2. **Verify the exact PostHog replay URL format** against a live recording before hardcoding it.
3. Multi-project: keep `posthogProjectId` in widget config (default `535632`) so future client apps on their own PostHog projects deep-link correctly.
4. Screenshot transport: ship v1 as compress-and-forward-through-the-proxy, or go straight to signed-URL direct-to-bucket? (Recommend forward for v1.)
5. Should the widget send the optional `project` label for Base Camp's account cross-check? (Recommend yes.)
6. Launch gating: PostHog feature flag vs a `NEXT_PUBLIC_` boolean.
7. Later: mount in the company + candidate portals (v1 is the team app only).

---

## 9. Build order (our side)

1. Scaffold the package repo + GitHub Packages registry; implement the widget + route factory + transport; publish `0.1.0`. Unit-test against a mock ingest so it doesn't block on Base Camp.
2. Leopard: install, mount in `(app)/layout.tsx`, add the proxy route + env, gate behind the flag.
3. End-to-end verify against the real Base Camp ingest once the coworker's endpoint is live.

Keep the package repo and the Leopard app changes as separately reviewable commits (distinct repos: package = Relay org; Leopard app = `leopard-eng/leopard` via `github-leopard`).

---

## 10. Verification / acceptance

- Widget renders only when `enabled`; form validates; the auto viewport shot is captured on open; manual multi-attach works; images compress under the cap.
- Submit `POST`s to `/api/bug-report`; the proxy forwards to Base Camp with the key; the key is absent from the client bundle (grep `.next`).
- `stakeholder` is stamped from the server session, not the client field.
- The replay URL is correct and opens the right session at ~the bug moment.
- Success shows a confirmation (no Base Camp link); a repeat submit with the same `idempotency_key` does not duplicate.
- Package unit tests: route factory (payload validation, trusted-reporter stamping, key forwarding, error paths) + a form component test.

---

## 11. Out of scope (owned elsewhere)

The Base Camp schema additions + the ingest endpoint (coworker; `docs/BUG-WIDGET-INGEST-SPEC.md` on `Relay-Build/basecamp`). We depend on that endpoint's contract (§2) for full end-to-end, but the package + its unit tests can be built against a mock first.
