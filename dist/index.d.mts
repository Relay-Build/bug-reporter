type BugReporterProps = {
    user: {
        name: string;
        email?: string;
    };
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
declare function BugReporter(props: BugReporterProps): React.ReactElement | null;

/**
 * Shared types and validation constants for @relay-build/bug-reporter.
 *
 * This module is client-agnostic. It must never contain a client name, a
 * PostHog project id, a feature-flag name, a project label, an ingest URL, or
 * an account id. Every client-specific value is supplied by the host at
 * install time.
 */
/** Bug severity levels. Exactly these three values are accepted. */
type Severity = "P0" | "P1" | "P2";
declare const SEVERITIES: readonly Severity[];

export { BugReporter, type BugReporterProps, SEVERITIES, type Severity };
