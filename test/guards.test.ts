import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Proves the client-agnostic + dependency guard genuinely FAILS when a client
 * identifier (or forbidden dependency) is planted, and PASSES on a clean tree.
 * The guard script accepts a root override so we can point it at a temp tree.
 */

const guardScript = join(__dirname, "..", "scripts", "guards.mjs");

function runGuard(root: string): { code: number; output: string } {
  try {
    const output = execFileSync("node", [guardScript, root], {
      encoding: "utf8",
    });
    return { code: 0, output };
  } catch (err) {
    const e = err as { status?: number; stdout?: string; stderr?: string };
    return {
      code: e.status ?? 1,
      output: `${e.stdout ?? ""}${e.stderr ?? ""}`,
    };
  }
}

function makeTree(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "rbbr-guard-"));
  for (const [rel, content] of Object.entries(files)) {
    const full = join(dir, rel);
    mkdirSync(join(full, ".."), { recursive: true });
    writeFileSync(full, content, "utf8");
  }
  return dir;
}

describe("client-agnostic + dependency guard", () => {
  it("passes on a clean tree", () => {
    const dir = makeTree({
      "src/index.ts": "export const endpoint = '/api/bug-report';\n",
    });
    try {
      const { code } = runGuard(dir);
      expect(code).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("fails when a client name is planted", () => {
    const dir = makeTree({
      "src/index.ts": "export const client = 'Leopard';\n",
    });
    try {
      const { code, output } = runGuard(dir);
      expect(code).toBe(1);
      expect(output).toMatch(/leopard/i);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("fails when a hardcoded posthog project id is planted", () => {
    const dir = makeTree({
      "src/config.ts": "export const posthogProjectId = 535632;\n",
    });
    try {
      const { code, output } = runGuard(dir);
      expect(code).toBe(1);
      expect(output).toMatch(/535632/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("fails when posthog-js is imported", () => {
    const dir = makeTree({
      "src/x.ts": "import posthog from 'posthog-js';\nexport default posthog;\n",
    });
    try {
      const { code, output } = runGuard(dir);
      expect(code).toBe(1);
      expect(output).toMatch(/posthog-js/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("fails when html2canvas is a dependency", () => {
    const dir = makeTree({
      "package.json": JSON.stringify({
        dependencies: { html2canvas: "^1.0.0" },
      }),
    });
    try {
      const { code, output } = runGuard(dir);
      expect(code).toBe(1);
      expect(output).toMatch(/html2canvas/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
