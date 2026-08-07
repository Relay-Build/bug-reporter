# @relay-build/bug-reporter

Reusable, **client-agnostic** in-app "Report a bug" widget for Relay's Next.js
apps. A user fills a short form (title, details, severity, optional manual
screenshots) and the report is proxied server-side into Relay's Base Camp bug
tracker, with a PostHog session-replay link when a recording is available.

The package knows nothing about any client: every client-specific value (the
current user, the PostHog project id + host, the ingest URL + key, the optional
`project` label) is passed in at install time.

- Client widget: `@relay-build/bug-reporter`
- Server route factory: `@relay-build/bug-reporter/server`
- Bundled, scoped stylesheet: `@relay-build/bug-reporter/styles.css`

See [`docs/BUG-REPORTER-WIDGET-SPEC.md`](docs/BUG-REPORTER-WIDGET-SPEC.md) (v2
spec) and [`docs/IMPLEMENTATION-PLAN.md`](docs/IMPLEMENTATION-PLAN.md). The
Base Camp ingest side (schema + endpoint) lives in `Relay-Build/basecamp` and
is owned separately.

## Install (git dependency)

During early development, consumers track `main`:

```json
{
  "dependencies": {
    "@relay-build/bug-reporter": "github:Relay-Build/bug-reporter#main"
  }
}
```

Before any production launch, pin an immutable tag (e.g.
`github:Relay-Build/bug-reporter#v0.1.0`). `dist/` is committed, so git-dependency
consumers install the repository tree and run no build step.

## Usage

### 1. Mount the widget (client)

```tsx
"use client";
import { BugReporter } from "@relay-build/bug-reporter";
import "@relay-build/bug-reporter/styles.css";

export function BugReporterHost({ user }: { user: { name: string; email?: string } }) {
  return (
    <BugReporter
      user={user}
      posthogProjectId={YOUR_POSTHOG_PROJECT_ID} // required, no default
      posthogHost="https://us.posthog.com"
      getSessionId={() => window.posthog?.get_session_id?.()}
      project="your-project-label"
      enabled={yourResolvedEnabledState}
    />
  );
}
```

`posthogProjectId` is required and has no default. The widget reads the host's
`window.posthog` singleton (or the injected `getSessionId`); it never imports
`posthog-js`. There is no automatic screenshot capture and no `html2canvas`
dependency — attachments are manual only.

### 2. Add the proxy route (server)

```ts
// app/api/bug-report/route.ts
import { createBugReportRoute } from "@relay-build/bug-reporter/server";

export const runtime = "nodejs";

export const { POST } = createBugReportRoute({
  ingestUrl: process.env.BASECAMP_INGEST_URL!,
  ingestKey: process.env.BASECAMP_INGEST_KEY!, // server-only
  getReporter: async (req) => {
    const user = await getCurrentUser(req); // your auth
    return user ? deriveDisplayName(user) : null; // null → 401
  },
});
```

`getReporter` stamps a trusted reporter server-side; the client-supplied name is
a display fallback only. The ingest key is read only here and forwarded to Base
Camp via the `x-bug-ingest-key` header — never in the browser bundle.

## Development

```bash
npm install
npm run verify   # typecheck + test + build + check:dist + guards
npm run mock-ingest  # local mock ingest server for manual testing
```

`dist/` is committed and enforced: `npm run check:dist` runs a clean build,
fails on stale artifacts, asserts the client entry begins with `"use client"`
and the server entry does not, and verifies every export target exists.
`npm run guards` fails on any hardcoded client identifier or forbidden
dependency (`posthog-js`, `html2canvas`).
