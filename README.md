# @relay-build/bug-reporter

Reusable in-app "Report a bug" widget for Relay's Next.js + Supabase client apps. It captures a title, details, severity (P0/P1/P2), screenshots, and a PostHog session-replay link, and posts the report into Relay's Base Camp bug tracker.

**Status:** spec stage, no code yet. The client-side spec is at `docs/BUG-REPORTER-WIDGET-SPEC.md` (landing via the open `docs/client-spec` PR). The Base Camp ingest side (schema + endpoint) lives in `Relay-Build/basecamp`.
