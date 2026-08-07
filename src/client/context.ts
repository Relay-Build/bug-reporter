/**
 * Diagnostic context capture and the delimited details block.
 *
 * The contract (§2) has no fields for viewport / UA / app version / timestamp,
 * so they are appended as a clearly delimited block at the end of `details`.
 * `page_url` is a real field and is NOT placed inside this block.
 */

export type DiagnosticContext = {
  viewport: string;
  userAgent: string;
  appVersion?: string;
  clientTimestamp: string;
};

const BLOCK_START = "--- bug reporter context ---";
const BLOCK_END = "--- end bug reporter context ---";

/**
 * Capture diagnostic context from the current window. Safe to call only in the
 * browser (after mount).
 */
export function captureDiagnosticContext(
  appVersion?: string,
  now: Date = new Date(),
): DiagnosticContext {
  const width = typeof window !== "undefined" ? window.innerWidth : 0;
  const height = typeof window !== "undefined" ? window.innerHeight : 0;
  const ua =
    typeof navigator !== "undefined" && navigator.userAgent
      ? navigator.userAgent
      : "";
  return {
    viewport: `${width}x${height}`,
    userAgent: ua,
    appVersion,
    clientTimestamp: now.toISOString(),
  };
}

/**
 * Build the outbound details string from the ORIGINAL user details plus a
 * single delimited context block. Always built from the original details so
 * retries never duplicate the block.
 */
export function buildDetailsWithContext(
  userDetails: string,
  context: DiagnosticContext,
): string {
  const lines: string[] = [BLOCK_START];
  lines.push(`viewport: ${context.viewport}`);
  lines.push(`user agent: ${context.userAgent}`);
  if (context.appVersion !== undefined && context.appVersion !== "") {
    lines.push(`app version: ${context.appVersion}`);
  }
  lines.push(`client timestamp: ${context.clientTimestamp}`);
  lines.push(BLOCK_END);
  return `${userDetails}\n\n${lines.join("\n")}`;
}
