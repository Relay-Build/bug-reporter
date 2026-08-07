#!/usr/bin/env node
/**
 * postbuild — runs after `tsup`.
 *
 *  1. Prepends the "use client" directive to the client JS entries. esbuild
 *     strips a module-level directive during bundling, so it is added here as
 *     the deterministic first statement. It is NEVER added to server entries.
 *  2. Normalizes declaration files so all four export-map targets exist:
 *     index.d.mts/.d.cts and server.d.mts/.d.cts. tsup emits the ESM
 *     declaration as `.d.ts`; rename it to `.d.mts`.
 */

import {
  readFileSync,
  writeFileSync,
  existsSync,
  renameSync,
  copyFileSync,
} from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "dist");

const USE_CLIENT = '"use client";';

// 1. Prepend "use client" to client JS entries (idempotent).
for (const name of ["index.mjs", "index.cjs"]) {
  const p = join(dist, name);
  if (!existsSync(p)) throw new Error(`postbuild: expected ${name} to exist`);
  let src = readFileSync(p, "utf8");
  src = src.replace(/^﻿/, "");
  const alreadyFirst = /^\s*("use client"|'use client')\s*;/.test(src);
  if (!alreadyFirst) {
    writeFileSync(p, `${USE_CLIENT}\n${src}`, "utf8");
  }
}

// Sanity: server entries must not carry the directive.
for (const name of ["server.mjs", "server.cjs"]) {
  const p = join(dist, name);
  if (!existsSync(p)) throw new Error(`postbuild: expected ${name} to exist`);
  const src = readFileSync(p, "utf8");
  if (/["']use client["']/.test(src)) {
    throw new Error(`postbuild: server entry ${name} unexpectedly contains a client directive`);
  }
}

// 2. Normalize declaration files. tsup emits ESM dts as `.d.ts`; we want
//    `.d.mts`. CJS dts is already `.d.cts`.
function ensureDeclarations(base) {
  const dts = join(dist, `${base}.d.ts`);
  const dmts = join(dist, `${base}.d.mts`);
  const dcts = join(dist, `${base}.d.cts`);

  if (existsSync(dts) && !existsSync(dmts)) {
    renameSync(dts, dmts);
  }
  // If for any reason only one of the two exists, mirror it to the other so
  // both export-map targets resolve.
  if (existsSync(dmts) && !existsSync(dcts)) {
    copyFileSync(dmts, dcts);
  }
  if (existsSync(dcts) && !existsSync(dmts)) {
    copyFileSync(dcts, dmts);
  }
  if (!existsSync(dmts) || !existsSync(dcts)) {
    throw new Error(`postbuild: could not produce declarations for ${base}`);
  }
}

ensureDeclarations("index");
ensureDeclarations("server");

console.log("postbuild OK");
