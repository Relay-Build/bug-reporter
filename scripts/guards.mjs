#!/usr/bin/env node
/**
 * guards — client-agnostic + dependency guards (Phase 5).
 *
 *  A. Fail if package source, dist/, or manifests contain known client
 *     identifiers (client-agnostic guard).
 *  B. Fail if manifests, source, lockfiles, or dist/ contain posthog-js,
 *     html2canvas, or html2canvas-pro dependencies/imports.
 *
 * Generic package terminology and the generic /api/bug-report endpoint default
 * are permitted.
 */

import { readFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { join, dirname, extname } from "node:path";
import { fileURLToPath } from "node:url";

// Root can be overridden (env or argv) so tests can point the guard at a temp
// tree containing a deliberately planted client identifier.
const defaultRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const root = process.env.GUARD_ROOT || process.argv[2] || defaultRoot;
const isDefaultRoot = root === defaultRoot;

const failures = [];
function fail(msg) {
  failures.push(msg);
}

/** Directories that are scanned for source/artifact content. */
const scanDirs = ["src", "dist", "scripts", "test"];
const scanExt = new Set([
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".mjs",
  ".cjs",
  ".json",
  ".css",
]);

function walk(dir, out) {
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir)) {
    if (name === "node_modules") continue;
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) walk(p, out);
    else if (scanExt.has(extname(p))) out.push(p);
  }
}

const files = [];
for (const d of scanDirs) walk(join(root, d), files);
// Manifests + lockfiles at the root.
for (const f of ["package.json", "package-lock.json"]) {
  const p = join(root, f);
  if (existsSync(p)) files.push(p);
}

/**
 * Known client identifiers that must never appear in the package. These are
 * planted-value checks: the package is client-agnostic, so a real client's
 * PostHog id, name, or flag slug appearing anywhere is a leak.
 *
 * NOTE: these are matched case-insensitively as whole tokens where sensible.
 */
const clientIdentifiers = [
  { label: "leopard client name", re: /\bleopard\b/i },
  { label: "leopard-v2 label", re: /leopard-v2/i },
  // A bare 6-digit PostHog project id literal in source/artifacts.
  { label: "hardcoded posthog project id 535632", re: /\b535632\b/ },
];

/**
 * Forbidden dependencies. We match actual import/require specifiers and
 * package.json dependency keys — NOT prose mentions in comments (the source
 * legitimately documents that these packages are intentionally absent).
 */
const forbiddenDeps = ["posthog-js", "html2canvas", "html2canvas-pro"];

function dependencyPatterns(dep) {
  const q = `['"]${dep.replace(/[-]/g, "\\-")}['"]`;
  return [
    // import ... from "dep" | export ... from "dep"
    new RegExp(`\\bfrom\\s*${q}`),
    // side-effect import "dep"
    new RegExp(`\\bimport\\s*${q}`),
    // require("dep") | import("dep")
    new RegExp(`\\b(?:require|import)\\s*\\(\\s*${q}`),
    // package.json dependency key: "dep":
    new RegExp(`${q}\\s*:`),
  ];
}

for (const file of files) {
  const rel = file.slice(root.length + 1);
  // These two files legitimately contain the forbidden tokens as fixtures/
  // patterns: the guard script itself and the test that proves the guard fires
  // on a planted identifier. Skip them only when scanning the real package
  // root (never when a test points us at a temp tree).
  if (
    isDefaultRoot &&
    (rel === join("scripts", "guards.mjs") ||
      rel === join("test", "guards.test.ts"))
  ) {
    continue;
  }

  const content = readFileSync(file, "utf8");

  for (const { label, re } of clientIdentifiers) {
    if (re.test(content)) {
      fail(`client identifier "${label}" found in ${rel}`);
    }
  }
  for (const dep of forbiddenDeps) {
    for (const re of dependencyPatterns(dep)) {
      if (re.test(content)) {
        fail(`forbidden dependency import/specifier "${dep}" found in ${rel}`);
        break;
      }
    }
  }
}

if (failures.length > 0) {
  console.error("\nguards FAILED:");
  for (const f of failures) console.error(` - ${f}`);
  process.exit(1);
}
console.log("guards OK");
