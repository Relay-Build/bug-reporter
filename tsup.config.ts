import { defineConfig } from "tsup";

/**
 * Two independent build configurations so the client entry can carry a
 * `"use client"` banner while the server entry never does. `splitting: false`
 * is set explicitly on both to avoid tsup's documented dual-entry directive
 * hoisting issue (a shared chunk could otherwise strip or misplace the
 * directive). React / React DOM / Next are externalized as peers.
 */

const external = [
  "react",
  "react/jsx-runtime",
  "react-dom",
  "next",
  "next/server",
];

export default defineConfig([
  {
    entry: { index: "src/index.ts" },
    format: ["esm", "cjs"],
    dts: true,
    splitting: false,
    sourcemap: false,
    clean: true,
    treeshake: true,
    external,
    // Emit the client CSS alongside the JS entry.
    injectStyle: false,
    // NOTE: the "use client" directive is NOT added via a banner here — esbuild
    // treats a module-level directive as a bundling directive and strips it.
    // It is prepended deterministically in scripts/postbuild.mjs instead.
    outExtension({ format }) {
      return { js: format === "esm" ? ".mjs" : ".cjs" };
    },
  },
  {
    entry: { server: "src/server.ts" },
    format: ["esm", "cjs"],
    dts: true,
    splitting: false,
    sourcemap: false,
    // Do not clean here; the client config above already cleaned the dir and
    // this second config must not wipe the client artifacts.
    clean: false,
    treeshake: true,
    external,
    // No "use client" banner: the server entry must never carry the directive.
    outExtension({ format }) {
      return { js: format === "esm" ? ".mjs" : ".cjs" };
    },
  },
]);
