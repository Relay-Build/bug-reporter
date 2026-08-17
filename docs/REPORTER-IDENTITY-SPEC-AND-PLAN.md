# Reporter Identity — Spec & Implementation Plan

**Status:** IMPLEMENTED in the package on branch `feat/submitter-email` (v0.2.0).
**Applies to:** `@relay-build/bug-reporter` (this repo) + each consumer app's
thin wiring.
**Supersedes for the reporter field only:** the free-text `stakeholder` model in
`docs/BUG-REPORTER-WIDGET-SPEC.md` §2/§4.

> **Base Camp confirmed (no upstream work left).** The field name is
> **`submitter_email`** (not the earlier proposed `reporter_email`), and the
> ingest endpoint **already accepts it**: `bug_submitters.email` exists,
> `resolveBugSubmitterId` dedupes by email, enriches a name-only record when an
> email later arrives, and auto-links the submitter to a portal contact with a
> matching email. The account's Bug submitters panel shows the email + contact
> link. The only missing piece was the widget sending it — which this branch
> does. Read `submitter_email` for `reporter_email` throughout below.

---

## 1. Problem

Filtering Base Camp bugs "by person" produces 2–3 records per human. The stated
theory was "users type their name differently." **Inspecting the Leopard
consumer disproves that** and pinpoints the real cause (see §1.1). The fix is:

- **Join on a stable key** — the logged-in **email**, not a display name.

Locking the UI field, the other half of the original ask, turns out to fix
nothing here (§1.1) — it's worth doing only as UX polish.

### 1.1 Root cause (confirmed in Leopard @ `#v0.1.0`)

Leopard **already** wires `getReporter` server-side, so the client-typed name is
**already overwritten** and never reaches Base Camp:

```ts
// leopard: src/app/api/bug-report/route.ts
getReporter: async () => {
  const u = await getCurrentUser();
  if (!u) return null;              // → 401
  return deriveDisplayName(u);      // ← the trusted stamp is a NAME
}

// leopard: src/lib/auth/display-name.ts
deriveDisplayName = ({ nickname, fullName, email }) =>
  nickname || fullName || email;   // mutable, optional, non-unique
```

So the trusted `stakeholder` is `nickname || fullName || email`. That value is
**unstable and non-unique**: it changes when a user sets/clears a nickname or
edits their full name, and two people can share a name. That — not user typing —
is why one human yields several records.

Meanwhile `CurrentUser.email` (Leopard's `src/lib/auth/session.ts`) is a
guaranteed non-null `string`, unique per Supabase auth identity — **the stable
key is already on the session, just not used as the key.** Leopard also already
passes `user.email` into `<BugReporter user={{ name, email }} />`.

### Key architectural fact

The trust guarantee lives server-side in `createBugReportRoute({ getReporter })`:
when configured (as Leopard does), the server **overwrites** the browser-supplied
reporter. Therefore:

- **Locking the UI field is cosmetic** and, in Leopard, changes nothing — the
  client name is already discarded server-side. Keep it only as UX polish.
- The client-typed name only "wins" when `getReporter` is **not** wired.
- `user.email` is accepted as a prop today but **never sent** to Base Camp —
  email currently goes nowhere. This is the gap to close.

---

## 2. Decisions (from review)

| # | Decision | Choice |
|---|----------|--------|
| Q1 | Is `getReporter` wired in the consumer app(s) today? | **Yes — confirmed in Leopard** (`#v0.1.0`, server-stamped from the session). So this is a *wrong-key* problem, not an untrusted-client problem. |
| Q2 | How does the stable identity reach Base Camp? | **New dedicated `reporter_email` field** (recommended). `stakeholder` demotes to optional display fallback. |
| Q3 | Who owns the display name? | **Base Camp resolves the canonical name from the email** (its user tables). The widget does not send a trusted name. |
| Q4 | Behavior when no trusted identity can be established? | **Degrade with a warning** (not fail-closed). |

### 2.1 Interim mitigation available NOW (no package or Base Camp change)

Because Leopard's `getReporter` already returns the string that becomes
`stakeholder`, a **one-line Leopard change** keys every record on email today,
with zero package work, zero Base Camp work, and no reinstall:

```ts
// leopard: src/app/api/bug-report/route.ts — return the stable key
return u.email;                    // instead of deriveDisplayName(u)
```

Every report for a person then carries the identical `stakeholder` (their
email), so "filter by person" collapses to one identity immediately. The only
downside: the `stakeholder` column shows an email until Base Camp maps it to a
name. This is a **stopgap** that buys time for the clean design below; it is not
mutually exclusive with it.

---

## 3. Design

### 3.1 Contract change (§2) — requires Base Camp to move first

Add one optional field to the multipart request:

- **`reporter_email`** — the reporter's stable, lower-cased login email. This is
  the authoritative join key. Base Camp resolves the display name from it.

`stakeholder` (reporter name) becomes **optional** and is treated by Base Camp
as a legacy/display fallback only. It is no longer the identity key.

Nothing else in §2 changes. No account id is ever sent (Base Camp still resolves
the account from the key).

> **Cross-repo dependency (blocking):** Base Camp must accept and route on
> `reporter_email` **before** the package sends it in production. If Base Camp's
> validator rejects unknown fields, sending it early breaks submissions. This is
> the same "Base Camp moves first" lesson from the context-split and 403 work.

### 3.2 Trust model

- **Authoritative path:** the server route derives the email from the
  authenticated session via `getReporter` and stamps `reporter_email`. The
  browser cannot influence it.
- **Degrade path (Q4):** if `getReporter` is not configured or cannot resolve an
  email, the route falls back to the client-provided `user.email` prop and emits
  a prominent one-per-instance warning (extending today's getReporter-omitted
  warning). The warning never logs the email or request data.
- **The client value is always a fallback, never trusted.** Even in degrade
  mode the value comes from the app-provided `user` prop — **not** from a text
  box the user edits. That is what "locking the field" means here.

### 3.3 Package API changes

**Client `BugReporterProps`:**

- `user: { name: string; email?: string }` → the reporter field is rendered
  **read-only** (display only; shows the name, and optionally the email). No
  editable name input, no `stakeholder` free text.
- `user.email` is used as the degrade-path `reporter_email` fallback. Strongly
  recommended to always pass it; a future major may make it required.
- The visible "Reporter" row shows who the report will be attributed to and is
  not editable.

**Server `getReporter`:** evolve the return type to carry a stable identity,
backward-compatibly:

```ts
type ReporterIdentity = { email: string; name?: string };
type GetReporter = (req: Request) =>
  | string                 // legacy: treated as stakeholder name only (no email)
  | ReporterIdentity       // new: email is the stable key
  | null | undefined       // no trusted reporter → degrade (Q4)
  | Promise<...>;
```

- New consumers return `{ email }` (name optional; Base Camp resolves it).
- Existing consumers returning a bare `string` keep working unchanged: it
  populates `stakeholder` only, so they retain today's behavior until they
  switch to `{ email }`. This enables a phased rollout.

**Server route (`createBugReportRoute`):**

- Stamp `reporter_email` from `getReporter().email` when available.
- Degrade: fall back to the validated client `reporter_email` (from `user.email`)
  and warn once per instance.
- Keep `stakeholder` optional in the outbound form (server-stamped name if
  `getReporter` returns one, else the client display name).
- Validation: `reporter_email` bounded + shape-checked (a plausible email); it is
  optional (degrade may omit it), consistent with Q4.

### 3.4 Privacy / analytics

- `bug_reported` analytics stays **severity-only**. The email is **never** sent
  to PostHog.
- Email travels only same-origin (browser → app proxy) and server-to-server
  (proxy → Base Camp), same as every other field.

### 3.5 Client-agnostic guardrails (unchanged)

- No client name, domain, project id, or account id in package source/`dist`.
- Email → name mapping lives entirely in **Base Camp**; per-app identity lives
  in each app's `getReporter`. The package only carries a generic
  `reporter_email` and stamps it.

---

## 4. What each side does

| Side | Change |
|------|--------|
| **Base Camp** (coworker) | Accept `reporter_email`; resolve/display the canonical name from it; group/filter on it. **Must land first.** |
| **Package** (this repo) | New `reporter_email` field end-to-end; `getReporter` returns `{ email }`; read-only reporter UI; degrade + warning; tests; version bump. |
| **Consumer apps** (e.g. Leopard) | Change `getReporter` to return `{ email: u.email, name: deriveDisplayName(u) }`; `user.email` is already passed to the host; repoint the pinned tag (`#v0.1.0` → `#v0.2.0`) + refresh lockfile. No other app code changes. |

---

## 5. Implementation plan (phased)

### Phase 0 — interim (optional, Leopard-only, ship anytime)
- One-line Leopard change per §2.1 (`getReporter` returns `u.email`). No package
  or Base Camp change, no reinstall. Immediate dedup relief; revert when the
  clean design ships.

### Phase A — shared types & contract
- Add `FIELD.REPORTER_EMAIL = "reporter_email"` to `src/shared/types.ts`.
- Add `MAX_REPORTER_EMAIL_LEN` and a conservative email-shape check helper.
- Define `ReporterIdentity` type.

### Phase B — server
- `validation.ts`: parse/validate optional `reporter_email` (bounded + shape).
- `create-bug-report-route.ts`: normalize `getReporter` return (string |
  ReporterIdentity), stamp `reporter_email` (trusted) with degrade fallback to
  the client value; extend the once-per-instance warning to cover
  "identity is client-provided / unstable" without logging the email.
- `validation.ts` `buildOutboundForm`: append `reporter_email` when present;
  keep `stakeholder` optional.

### Phase C — client
- `bug-reporter.tsx`: render the Reporter row **read-only** (remove the editable
  input + `stakeholder` state as free text); show `user.name` (and optionally
  `user.email`).
- `request.ts`: send `reporter_email` from `user.email` (degrade fallback) and a
  display `stakeholder` from `user.name`; never a user-typed value.

### Phase D — docs & tests
- Update `docs/BUG-REPORTER-WIDGET-SPEC.md` §2/§4 for `reporter_email` + the
  read-only reporter field.
- Tests: server stamps trusted email over a spoofed client email; degrade path
  sends the client email + warns without logging it; `reporter_email` shape
  validation; outbound form carries `reporter_email`; UI reporter field is not
  editable; email never appears in `bug_reported` analytics; guard/`check:dist`
  still green.
- Mock ingest records `reporter_email` for assertions.

### Phase E — release & rollout
- Version bump to **v0.2.0** (pre-1.0 minor may carry the contract addition + UI
  change). CHANGELOG.
- Rollout order: **(1) Base Camp accepts `reporter_email` → (2) tag package
  v0.2.0 → (3) consumer apps update `getReporter` + repoint tag + refresh
  lockfile.**

All existing gates stay green (typecheck, vitest, build, check:dist, CSS scope,
client-agnostic + no-posthog-js/html2canvas guards).

---

## 6. Alternatives considered

- **Reuse `stakeholder` to carry the email** (no Base Camp change): avoids the
  cross-repo dependency, but overloads a "name" field with an email and reads
  poorly wherever `stakeholder` is displayed raw. Rejected in favor of a clean
  dedicated field, given Q3 (Base Camp resolves name) and a cooperative Base
  Camp owner. *Fallback option if Base Camp cannot add a field.*
- **Fail-closed guard** (reject when no trusted identity): strongest integrity,
  but rejected per Q4 in favor of degrade-with-warning.
- **Send a trusted display name instead of email:** names are the unstable key
  we are trying to escape; rejected.

---

## 7. Risks / notes

- **Breaking-ish API:** `getReporter`'s richer return type is backward-compatible
  (union), but the read-only reporter UI and the `reporter_email` field are
  behavior changes → a deliberate version bump + per-app update.
- **Degrade quality:** with Q4, an app that never wires `getReporter` and never
  passes `user.email` still yields no stable key. The warning is the signal;
  consider revisiting fail-closed once all apps are migrated.
- **Email normalization:** lower-case + trim before stamping so casing variants
  collapse to one key. Base Camp should also normalize defensively.

---

## 8. Open items to resolve before building

1. ~~Inspect Leopard's current wiring.~~ **Resolved:** Leopard `#v0.1.0` wires
   `getReporter` → `deriveDisplayName(getCurrentUser())`; email is on the session
   and already passed to the client host (§1.1).
2. **Decide interim vs. clean (or both):** ship the §2.1 one-line Leopard stopgap
   now for immediate relief, and/or proceed to the dedicated-field design.
3. **Confirm with the Base Camp owner** that `reporter_email` will be accepted
   and used for name resolution, and that unknown fields are ignored (not
   rejected) during the transition window.
4. **Field name** — confirm `reporter_email` (vs `reporter_login`, `email`) with
   Base Camp so both sides match exactly.
5. Confirm whether `user.email` should become a **required** prop now or in a
   later major.
