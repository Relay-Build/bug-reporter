/**
 * Server entry for @relay-build/bug-reporter.
 *
 * This entry MUST NOT carry the "use client" directive. It exposes the Next.js
 * route factory and the shared types/constants that host route handlers need.
 */

export {
  createBugReportRoute,
  type CreateBugReportRouteConfig,
  type BugReportRoute,
  type GetReporter,
} from "./server/create-bug-report-route.js";

export { forwardToIngest, type ForwardArgs } from "./server/transport.js";
export {
  validateReport,
  buildOutboundForm,
  type ValidatedReport,
} from "./server/validation.js";
export { ValidationError, TransportError } from "./server/errors.js";

export {
  LIMITS,
  SEVERITIES,
  isSeverity,
  isAllowedImageMime,
  ALLOWED_IMAGE_MIME,
  FIELD,
  INGEST_KEY_HEADER,
  isPlausibleEmail,
  normalizeEmail,
  type Severity,
  type IngestSuccess,
  type ReporterIdentity,
} from "./shared/types.js";
