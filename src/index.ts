/**
 * Client entry for @relay-build/bug-reporter.
 *
 * The tsup build prepends the "use client" directive to this entry's output.
 * Keep only client-safe exports here.
 */

export { BugReporter, type BugReporterProps } from "./client/bug-reporter.js";
export { SEVERITIES, type Severity } from "./shared/types.js";
