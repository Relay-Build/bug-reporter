#!/usr/bin/env node
/**
 * check:dist — proves the committed dist/ is fresh and correctly shaped.
 *
 *  1. Runs a clean build.
 *  2. Fails when `git diff --exit-code -- dist` shows stale/missing artifacts.
 *  3. Asserts every dist/index.* JS entry's FIRST executable statement is
 *     exactly the "use client" directive.
 *  4. Asserts no dist/server.* JS entry begins with or contains a client
 *     directive.
 *  5. Asserts every export-map target exists (including .d.mts/.d.cts).
 *  6. Asserts dist/ contains no posthog-js or html2canvas imports.
 */

import { execFileSync } from "node:child_process";
import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "dist");

const failures = [];
function fail(msg) {
  failures.push(msg);
}

function run(cmd, args) {
  return execFileSync(cmd, args, { cwd: root, encoding: "utf8" });
}

// 1. Clean build.
console.log("check:dist — building…");
run("npm", ["run", "build"]);

// 2. Committed dist/ must match the fresh build.
try {
  execFileSync("git", ["diff", "--exit-code", "--", "dist"], {
    cwd: root,
    stdio: "pipe",
  });
} catch {
  fail(
    "committed dist/ is stale: rebuild and commit dist/ (git diff -- dist is non-empty).",
  );
}
// Also catch untracked (missing-from-commit) dist files.
const untracked = run("git", [
  "ls-files",
  "--others",
  "--exclude-standard",
  "--",
  "dist",
]).trim();
if (untracked) {
  fail(`untracked dist/ files present (commit them):\n${untracked}`);
}

/** Return the first executable statement text (strips comments/blank lines). */
function firstStatement(source) {
  // Remove leading BOM.
  let s = source.replace(/^﻿/, "");
  let i = 0;
  while (i < s.length) {
    // Skip whitespace.
    if (/\s/.test(s[i])) {
      i++;
      continue;
    }
    // Skip line comments.
    if (s.startsWith("//", i)) {
      const nl = s.indexOf("\n", i);
      i = nl === -1 ? s.length : nl + 1;
      continue;
    }
    // Skip block comments.
    if (s.startsWith("/*", i)) {
      const end = s.indexOf("*/", i);
      i = end === -1 ? s.length : end + 2;
      continue;
    }
    break;
  }
  // Read up to the next semicolon or newline.
  const rest = s.slice(i);
  const end = rest.search(/[;\n]/);
  return (end === -1 ? rest : rest.slice(0, end)).trim();
}

function isUseClient(stmt) {
  return stmt === '"use client"' || stmt === "'use client'";
}

const clientEntries = ["index.mjs", "index.cjs"];
const serverEntries = ["server.mjs", "server.cjs"];

for (const name of clientEntries) {
  const p = join(dist, name);
  if (!existsSync(p)) {
    fail(`missing client artifact: dist/${name}`);
    continue;
  }
  const src = readFileSync(p, "utf8");
  const first = firstStatement(src);
  if (!isUseClient(first)) {
    fail(
      `dist/${name} first statement is not "use client" (got: ${JSON.stringify(
        first,
      )}).`,
    );
  }
}

for (const name of serverEntries) {
  const p = join(dist, name);
  if (!existsSync(p)) {
    fail(`missing server artifact: dist/${name}`);
    continue;
  }
  const src = readFileSync(p, "utf8");
  const first = firstStatement(src);
  if (isUseClient(first)) {
    fail(`dist/${name} must NOT begin with a client directive.`);
  }
  if (/["']use client["']/.test(src)) {
    fail(`dist/${name} must NOT contain a client directive anywhere.`);
  }
}

// 5. Export-map targets exist.
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const targets = new Set();
function collectTargets(node) {
  if (typeof node === "string") {
    if (node.startsWith("./dist/")) targets.add(node);
    return;
  }
  if (node && typeof node === "object") {
    for (const v of Object.values(node)) collectTargets(v);
  }
}
collectTargets(pkg.exports);
for (const t of targets) {
  if (!existsSync(join(root, t))) {
    fail(`export-map target does not exist: ${t}`);
  }
}
// Explicitly require all four declaration targets.
for (const decl of [
  "index.d.mts",
  "index.d.cts",
  "server.d.mts",
  "server.d.cts",
]) {
  if (!existsSync(join(dist, decl))) {
    fail(`missing declaration target: dist/${decl}`);
  }
}

// 6. No posthog-js / html2canvas in dist.
const forbiddenInDist = [
  /["']posthog-js["']/,
  /["']html2canvas(-pro)?["']/,
];
import("node:fs").then(({ readdirSync }) => {
  for (const f of readdirSync(dist)) {
    if (!/\.(mjs|cjs|js)$/.test(f)) continue;
    const src = readFileSync(join(dist, f), "utf8");
    for (const re of forbiddenInDist) {
      if (re.test(src)) fail(`dist/${f} references a forbidden dependency: ${re}`);
    }
  }
  finish();
});

function finish() {
  if (failures.length > 0) {
    console.error("\ncheck:dist FAILED:");
    for (const f of failures) console.error(` - ${f}`);
    process.exit(1);
  }
  console.log("check:dist OK");
}
