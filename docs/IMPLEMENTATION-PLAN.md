# Bug Reporter Widget — Implementation Plan

**Status:** revised for review; no implementation has started.  
**Source of truth:** `docs/BUG-REPORTER-WIDGET-SPEC.md` v2.  
**Package repository:** public `Relay-Build/bug-reporter`.  
**First reference consumer:** `leopard-eng/leopard` (a separate repository).

This plan covers only the reusable client package, its Next.js route factory, and the thin per-app integration. The Base Camp schema and ingest endpoint are owned elsewhere and are explicitly out of scope. The multipart contract in spec section 2 is unchanged.

## Changes incorporated in this revision

- The repository is public. All private-repository, cross-org token, deploy-key, and credential-spike work has been removed.
- During early development consumers track `github:Relay-Build/bug-reporter#main`. Before any production launch they must switch to an immutable `#vX.Y.Z` tag.
- `dist/` remains committed. Git dependencies install the repository tree and consumers perform no package build.
- tsup uses `splitting: false`. CI explicitly proves that client artifacts begin with `"use client"` and server artifacts do not.
- The trigger and panel render through `createPortal(..., document.body)` to avoid host stacking-context traps. CSS uses the `rbbr-` namespace, a hardened reset, and static selector validation. Shadow DOM is recorded as considered but deferred for v0.1.0.
- `createBugReportRoute()` emits a prominent warning whenever `getReporter` is omitted.
- Manual replay URL offset parsing is guarded by `try/catch` and falls back to `t=0` for malformed or missing session IDs. The PostHog SDK-generated URL remains primary.
- The default `bug_reported` analytics event contains `severity` only; report titles are never sent to PostHog.
- Manual image decoding uses `createImageBitmap(file, { imageOrientation: "from-image" })` where supported.
- Export conditions put `types` first and ship format-correct `.d.mts` and `.d.cts` declarations for both public entry points.

## Locked decisions and invariants

1. The package is client-agnostic. Client names, PostHog IDs, flag names, project labels, routes other than the generic endpoint default, and account information must never appear in package source or `dist/`.
2. `posthogProjectId` is required and has no default. Each host passes its own value.
3. There is no automatic screenshot capture and no html2canvas dependency. Attachments are manual only.
4. Missing or disabled session recording never blocks a report. In that case the replay fields are omitted.
5. Distribution is a public Git dependency with committed build artifacts. `"private": true` is retained solely to prevent accidental npm publication; it does not prevent Git installation.
6. The Base Camp request fields, header, response, and error meanings remain exactly those in spec section 2.
7. Package development and testing use a local mock ingest. The coworker-owned live endpoint gates only final end-to-end verification.

## Phase 0 — Contract and package boundaries

### Steps

- Freeze the section 2 multipart contract as the only outbound interface.
- Define shared validation constants used by the component and route:
  - Raw request maximum: `4_500_000` bytes.
  - Conservative client attachment budget: approximately `4_000_000` bytes, leaving room for text fields and multipart framing.
  - Maximum five manual image attachments.
  - Maximum image edge around 1600 pixels.
  - Initial JPEG quality around 0.8, reduced when required to remain under budget.
- Record package coupling guardrails: no client IDs, feature-flag names, project labels, ingest URLs, account IDs, or client environment reads.
- Confirm one real replay link for each client integration before that client launches.
- Obtain the canonical per-client `project` label from the Base Camp endpoint owner without changing the Base Camp implementation.

### Files

No implementation files change in this phase.

### Dependencies

- Kevin: confirm a real replay link and launch gating for each consumer.
- Base Camp owner: confirm each consumer's optional `project` label.

## Phase 1 — Package scaffold, build boundary, and committed artifacts

This is the first review unit in `Relay-Build/bug-reporter`.

### Files to create or change

- `package.json`
- `package-lock.json`
- `tsconfig.json`
- `tsup.config.ts`
- `vitest.config.ts`
- `.gitignore`
- `src/index.ts`
- `src/server.ts`
- `src/shared/types.ts`
- `scripts/check-dist.mjs`
- `.github/workflows/ci.yml`
- `dist/**` (generated and committed)

### Package configuration

- Set the package name to `@relay-build/bug-reporter`, initial version to `0.1.0`, and `"private": true` as an accidental-registry-publish guard.
- Do not define `publishConfig`, registry authentication, a publish workflow, or a `prepare` script.
- Declare React, React DOM, and Next as peers because the client entry uses React and `createPortal`, while the server entry exposes a Next route handler.
- Do not depend on `posthog-js`, `html2canvas`, or `html2canvas-pro`.
- Keep development-only build and test tools in `devDependencies`.
- Point the export map at committed artifacts. Use condition order that puts `types` first inside each module-format branch, for example:

```json
{
  "exports": {
    ".": {
      "import": {
        "types": "./dist/index.d.mts",
        "default": "./dist/index.mjs"
      },
      "require": {
        "types": "./dist/index.d.cts",
        "default": "./dist/index.cjs"
      }
    },
    "./server": {
      "import": {
        "types": "./dist/server.d.mts",
        "default": "./dist/server.mjs"
      },
      "require": {
        "types": "./dist/server.d.cts",
        "default": "./dist/server.cjs"
      }
    }
  }
}
```

- Emit or normalize declarations so all four `.d.mts`/`.d.cts` targets exist and describe their matching runtime format.
- Mark the emitted client CSS as a side effect.
- Keep `files` metadata suitable for a later npm graduation, even though Git dependencies receive the repository tree.

### tsup configuration

- Build the client and server as separate entries.
- Produce ESM, CJS, and declarations.
- Set `splitting: false` explicitly for every build configuration. This avoids the documented tsup dual-entry directive issue.
- Add `"use client"` only to the client build banner. Never add it to the server entry.
- Externalize `react`, `react/jsx-runtime`, `react-dom`, `next`, and `next/server`.
- Clean output deterministically before builds.

### Committed `dist/` enforcement

`scripts/check-dist.mjs` and CI will:

1. Run a clean build.
2. Fail when `git diff --exit-code -- dist` shows stale or missing committed artifacts.
3. Read every `dist/index.*` JavaScript entry and assert its first executable statement is exactly the `"use client"` directive.
4. Read every `dist/server.*` JavaScript entry and assert it does not begin with or contain a client directive.
5. Assert all export-map targets exist, including `.d.mts` and `.d.cts` files.
6. Assert source and `dist/` contain neither PostHog imports nor html2canvas dependencies.

## Phase 2 — Server route factory and pure transport

The verified server design and Base Camp request shape remain unchanged.

### Files to create

- `src/server/create-bug-report-route.ts`
- `src/server/transport.ts`
- `src/server/validation.ts`
- `src/server/errors.ts`

### Route factory

- Implement `createBugReportRoute({ ingestUrl, ingestKey, getReporter? })` and return `{ POST }`.
- Keep `runtime = "nodejs"` as a statically exported constant in each host route.
- Read the raw incoming body with an exact byte cap before multipart parsing; return `413` when oversized.
- Require `multipart/form-data` and validate:
  - Nonempty bounded title and details.
  - Severity exactly `P0`, `P1`, or `P2`.
  - A valid idempotency key.
  - Optional bounded page URL, project label, PostHog session ID, and replay URL.
  - Zero to five image files with image MIME, per-file limits, and aggregate limits.
- Permit both replay fields to be absent. Reject inconsistent partial replay input rather than manufacturing missing data server-side.
- If `getReporter` is configured, call it with the request, return `401` when it cannot identify an authenticated reporter, and replace the client stakeholder with the trusted name.
- If `getReporter` is omitted, retain the documented client-name fallback but emit a warning in every environment. The production warning must be concise and prominent; development adds remediation text explaining that reporter identity is client-controlled without the hook. Warn once per factory instance and never include request or reporter data.
- Rebuild outbound `FormData` from validated values. Drop unknown fields, append optional values only when present, and guarantee the trusted stakeholder value.

### Pure transport

- Accept the ingest key as an explicit argument; never read an environment variable inside the package.
- Add `x-bug-ingest-key` only on the server-to-server request.
- Let `fetch` create the multipart boundary.
- Apply a bounded timeout.
- Pass upstream `400`, `401`, and `413` through safely.
- Map timeout to `504`; map network failure, bad JSON, bad success shape, and unexpected upstream errors to safe `502` responses.
- Return `{ id, url }` on success, while the client intentionally ignores `url`.
- Never log payloads, details, files, reporter fields, URLs containing user data, or the key.

## Phase 3 — Client component, body portal, and CSS isolation

### Files to create

- `src/client/bug-reporter.tsx`
- `src/client/bug-reporter.css`
- `src/client/image-processing.ts`
- `src/client/posthog.ts`
- `src/client/request.ts`
- `src/client/context.ts`

### Public props

```ts
type BugReporterProps = {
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
```

- `posthogProjectId` is required in TypeScript and runtime-validated. It has no default.
- Client-neutral defaults are allowed for `endpoint` (`/api/bug-report`), `posthogHost` (`https://us.posthog.com`), position, and theme.
- When disabled, render nothing and perform no PostHog, DOM-portal, or network work.

### Body portal and accessibility

- After client mount, portal a single `.rbbr-root` containing both the trigger and panel directly into `document.body` with `createPortal`.
- Avoid accessing `document` during server rendering; create the portal only after mount and clean it up on unmount.
- Portaling both surfaces avoids trapping fixed UI inside a host ancestor with `transform`, `filter`, `perspective`, or `contain`, and reduces host descendant-selector collisions.
- Implement initial focus, focus trap, Escape close, semantic labels, keyboard-operable severity and attachments, and focus restoration to the trigger.

### CSS isolation

- Prefix every class with `rbbr-` and every custom property with `--rbbr-`.
- Anchor every selector under `.rbbr-root`. Emit no `:root`, global reset, bare tag, unscoped attribute, or host-class selector.
- Apply `all: revert` at the widget root and descendants, then explicitly restore box sizing, font inheritance policy, display, controls, and accessibility-critical properties.
- Give critical layout/control declarations scoped `!important` protection where necessary so host `* { ... !important }` rules cannot win. Keep this narrowly limited to isolation properties rather than all visual styling.
- Make theme and position root data attributes, not global classes.
- Ensure the widget stylesheet cannot affect elements outside `.rbbr-root`.
- Record Shadow DOM as considered and deferred for v0.1.0: it offers harder isolation but adds focus, portal, form, theming, and React integration complexity that is unnecessary if the scoped/reset contract passes static validation and browser smoke tests.

## Phase 4 — Replay, diagnostic context, manual images, and submission

### Replay capture and graceful degradation

- On panel open, capture the session ID, replay URL, page URL, viewport dimensions, user agent, optional app version, and client timestamp.
- Resolve the session ID through the injected getter, falling back to `window.posthog?.get_session_id?.()`.
- If the singleton reports `sessionRecordingStarted() === false`, or if there is no usable session ID, omit both replay fields and continue normally.
- When a recording is available:
  1. Prefer `window.posthog.get_session_replay_url({ withTimestamp: true })`.
  2. If unavailable or empty, hand-build `${posthogHost}/project/${posthogProjectId}/replay/${sessionId}?t=${offsetSeconds}`.
  3. Wrap UUIDv7 timestamp extraction and offset calculation in `try/catch`.
  4. On any missing, malformed, unexpected, or non-UUIDv7 session value, use `t=0` rather than failing the report.
- Never import `posthog-js`.

### Diagnostic context

- Keep the visible user details unchanged in component state.
- At submission, append one clearly delimited block to the outbound details:

```text
<user details>

--- bug reporter context ---
viewport: 1440x900
user agent: ...
app version: ...
client timestamp: 2026-08-07T...
--- end bug reporter context ---
```

- Omit the app-version line when absent.
- Build from the original user details on every retry so the context block is never duplicated.
- Send `page_url` through its real contract field, not inside this block.

### Manual image processing

- Support drag/drop and multi-file picker only. There is no automatic capture module or dependency.
- Decode with `createImageBitmap(file, { imageOrientation: "from-image" })` where supported so EXIF orientation is applied before resizing.
- Provide a safe fallback decoder for browsers lacking that overload, and surface a per-file error when a format cannot be decoded.
- Downscale to approximately 1600px maximum edge and encode to JPEG near quality 0.8.
- Iteratively reduce quality/dimensions when necessary to satisfy the aggregate attachment budget.
- Show previews, byte sizes, validation feedback, and removal controls.

### Submission and analytics

- Create one `crypto.randomUUID()` per draft, preserve it across retryable failures, and reset it only after success or a deliberate new draft.
- Disable duplicate submission while a request is in flight.
- Default analytics to `window.posthog?.capture("bug_reported", { severity })` only. Never include title, details, reporter, URL, attachment metadata, or diagnostic context in PostHog.
- POST same-origin multipart data to `endpoint`.
- Show “Report sent” and optionally the returned ID. Never display or navigate to the Base Camp URL.

## Phase 5 — Tests and local mock ingest

### Files to create

- `test/server/create-bug-report-route.test.ts`
- `test/server/transport.test.ts`
- `test/client/bug-reporter.test.tsx`
- `test/client/image-processing.test.ts`
- `test/client/posthog.test.ts`
- `test/client/context.test.ts`
- `test/client/css-scope.test.ts`
- `test/helpers/mock-ingest.ts`
- `scripts/mock-ingest.ts`

### Server coverage

- Missing/malformed fields, invalid severity, wrong content type, and malformed multipart.
- Raw-body overflow, too many files, non-image MIME, per-file overflow, and aggregate overflow.
- Replay fields absent, both present, and inconsistent partial input.
- Trusted reporter overwrites a spoofed client stakeholder.
- Missing authenticated reporter returns `401` when `getReporter` is configured.
- Omitting `getReporter` emits the expected production-safe warning and uses the fallback without logging identity.
- Outbound FormData contains only validated fields.
- Exact ingest-key forwarding through `x-bug-ingest-key`.
- Upstream `400`, `401`, `413`, timeout, network failure, invalid JSON, invalid success shape, and unexpected status.

### Client coverage

- Required `posthogProjectId` and no client-specific default.
- Disabled rendering, panel accessibility, validation, and focus behavior.
- Body portal is attached only after mount and removed on cleanup.
- Manual multi-attach, preview, removal, EXIF-oriented decode call, compression, and budget rejection.
- SDK replay URL is preferred.
- Hand-built replay URL works for a valid UUIDv7 session.
- Missing and malformed session IDs are caught and use `t=0` or omit replay fields as appropriate without blocking submission.
- Recording-disabled and no-session submissions omit replay fields.
- Diagnostic context is delimited and appended exactly once; `page_url` stays independent.
- `bug_reported` contains severity only.
- Retries reuse the idempotency key; success exposes no Base Camp link.

### Static CSS test

Do not use JSDOM to claim cascade isolation. Instead, parse the compiled CSS and fail when:

- A selector is not rooted under `.rbbr-root`.
- A class or custom property lacks the `rbbr-`/`--rbbr-` prefix.
- A selector contains bare global tags, `:root`, `html`, `body`, global wildcard rules, or unscoped attributes.
- The required root reset and critical isolation declarations are absent.

Add a real-browser smoke check later in verification for stacking, focus, and visual behavior; keep the automated unit assertion static and deterministic.

### Mock ingest

- Accept the unchanged section 2 request.
- Record received headers and FormData for assertions.
- Deduplicate by idempotency key and return the original ID.
- Support deterministic `400`, `401`, `413`, `500`, delayed, and malformed-response modes.
- Require no Base Camp URL, key, or external network access.

### Client-agnostic and dependency guards

- Fail CI if package source or `dist/` contains known client identifiers such as `535632`, `Leopard`, or `leopard-v2`.
- Fail CI if manifests, source, lockfiles, or `dist/` contain `posthog-js`, `html2canvas`, or `html2canvas-pro` dependencies/imports.
- Permit generic package terminology and the generic `/api/bug-report` endpoint default.

## Phase 6 — Development distribution and tagged release

### Early-development model

- Keep the public repository's `main` buildable at every push.
- Every package change includes rebuilt committed `dist/`; `check:dist` prevents source-only pushes.
- Early consumers use:

```json
{
  "dependencies": {
    "@relay-build/bug-reporter": "github:Relay-Build/bug-reporter#main"
  }
}
```

- A package rebuild and push updates `main`; consumers receive it on their next intentional dependency install/lockfile refresh.
- Consumer lockfiles still capture a resolved commit. Updating from `main` requires regenerating and reviewing the lockfile; installs with an unchanged frozen lockfile remain stable.
- Nothing running in production may depend on `#main`.

### Release and production model

1. Run clean install, typecheck, all tests, mock-ingest tests, build, and `check:dist`.
2. Verify `dist/index.*` begins with `"use client"`, `dist/server.*` does not, and every export/type target exists.
3. Inspect committed CSS and the static scope report.
4. Update version and changelog according to SemVer.
5. Commit source, lockfile, and generated `dist/` together.
6. Tag the exact reviewed commit with immutable `vX.Y.Z` (initially `v0.1.0`) and push the tag.
7. Install that tag in a clean Next consumer fixture and run a production build.
8. Before any client environment goes live, change its dependency from `#main` to the reviewed `#vX.Y.Z` tag and commit its refreshed lockfile.

There is no registry publish, `.npmrc` authentication, package token, GitHub Packages workflow, or consumer build step. A later move to a private `@relay-build` npm scope is a separate graduation project.

## Phase 7 — Leopard reference integration

This is a separate review unit in the public consumer pattern's first app, `leopard-eng/leopard`. Leopard-specific values stay exclusively in that repository.

### Files to create or change

- `package.json`
- `bun.lock`
- `src/app/(app)/layout.tsx`
- `src/app/api/bug-report/route.ts`
- `src/components/bug-reporter/bug-reporter-host.tsx`
- `src/lib/auth/display-name.ts`
- `src/components/app-shell/app-sidebar.tsx`
- Deployment/environment documentation

### Installation model

- During active joint development, add:

```json
"@relay-build/bug-reporter": "github:Relay-Build/bug-reporter#main"
```

- Intentionally refresh and review `bun.lock` when pulling a new package `main` commit.
- Before the first preview intended for launch approval—and always before production—replace `#main` with the reviewed tag, initially `#v0.1.0`, then regenerate and commit `bun.lock`.
- No repository token, deploy key, `.npmrc`, install credential, or Vercel build secret is needed because the package repository is public.

### Host wrapper

- Add a `"use client"` wrapper around `BugReporter`.
- Import Leopard's existing PostHog singleton only in Leopard.
- Pass Leopard's values explicitly:
  - `posthogProjectId={535632}`
  - `posthogHost="https://us.posthog.com"`
  - `getSessionId={() => posthog.get_session_id()}`
  - Leopard's approved `project` label
  - Leopard's reporter display data
  - Leopard's resolved enabled state
- Resolve `bug-reporter` through the existing PostHog singleton. Once loaded, the PostHog flag is authoritative; `NEXT_PUBLIC_BUG_REPORTER_ENABLED` is only a pre-flag/unavailable fallback. Start the flag off.

### Identity and layout

- Extract the existing `deriveDisplayName` into `src/lib/auth/display-name.ts` and update `AppSidebar` to use the shared helper.
- Keep `src/app/(app)/layout.tsx` as a server component.
- Reuse cached `getCurrentUser()`, derive the display value, and mount the client wrapper as a sibling to `AppSidebar`.
- The package itself portals the trigger and panel to `document.body` after mount.

### Proxy route

- Create `src/app/api/bug-report/route.ts`.
- Export `runtime = "nodejs"`.
- Configure the factory with server-only `BASECAMP_INGEST_URL`, `BASECAMP_INGEST_KEY`, and a `getReporter` backed by `getCurrentUser()` plus `deriveDisplayName`.
- Keep the route behind existing `src/proxy.ts` authentication; do not add a public/worker bypass.
- Use `scrubPII` if any error metadata is attached to Sentry. Never attach FormData, files, reporter details, or keys.

### Environment

- Server runtime only: `BASECAMP_INGEST_URL`, `BASECAMP_INGEST_KEY`.
- Browser fallback only: `NEXT_PUBLIC_BUG_REPORTER_ENABLED`.
- No public Base Camp variables and no package-install credential.

## Phase 8 — Verification and rollout

### Package verification

- Clean install, typecheck, tests, mock ingest, build, and `check:dist`.
- Verify both exports from ESM and CJS consumers and confirm `.d.mts`/`.d.cts` resolution.
- Assert client directive placement at the first executable statement of every client artifact and its absence from server artifacts.
- Confirm the public Git dependency installs from both `#main` and `#v0.1.0` without running a build or lifecycle script.
- Confirm `posthog-js` and every html2canvas package are absent from manifests, source, lockfile, and `dist/`.
- Confirm no Leopard-specific value appears in package source or artifacts.
- Parse compiled CSS and enforce the scoping rules.
- Run a browser smoke fixture with hostile host stacking contexts and resets to verify the body portal, fixed placement, focus trap, theme, and control appearance.

### Consumer verification

- Widget remains absent when disabled.
- Manual attach, multi-attach, preview, removal, orientation, compression, and cap enforcement work.
- Reports submit with an active replay, recording disabled, no session ID, and malformed fallback session ID.
- The diagnostic block appears exactly once and `page_url` remains separate.
- Analytics emits severity only.
- Success shows a confirmation/reference ID without the Base Camp URL.
- Retrying a failed draft preserves its idempotency key.
- Altering the browser reporter field cannot change the server-stamped stakeholder.
- `getReporter` is configured in every production consumer, so its omission warning never appears in a valid integration.
- The ingest header appears only on the server-to-server request.

### Secret-leak checks

- Search `.next/static` and client source maps for `BASECAMP_INGEST_KEY`, `x-bug-ingest-key`, and the literal ingest-key value; all must be absent.
- Search the entire `.next` tree for the literal key; it must be absent.
- Environment-variable and header names can legitimately exist in server chunks, so name-only scans are scoped to client artifacts.
- Verify no report title, details, reporter name, attachment metadata, or diagnostic context is emitted to PostHog.

### Live end-to-end

- Complete all package and consumer checks against the local mock first.
- Once the coworker-owned endpoint is available, configure a tagged Leopard preview build.
- Submit reports with and without manual attachments and with replay available/unavailable.
- Confirm account routing, optional project cross-check, attachments, severity, trusted reporter, and idempotent duplicate handling.
- Open the real replay and confirm the timestamp lands near the reporting moment.
- Enable the PostHog flag for internal testers before widening rollout.

The live Base Camp endpoint gates only this final section. It does not block package implementation, mock-based tests, committed artifacts, public Git installation, tagging, or the separately reviewed Leopard integration.

## Review boundaries

1. **Package PR:** scaffold, server, client, tests, committed `dist/`, CI, and documentation in `Relay-Build/bug-reporter`.
2. **Package release:** immutable reviewed tag, initially `v0.1.0`.
3. **Consumer PR:** Leopard reference integration in `leopard-eng/leopard`, tracking `#main` only during development and switching to the pinned release tag before launch.
4. **Operational verification:** live Base Camp end-to-end after the external endpoint is ready.

Implementation must not begin until this plan is approved.
