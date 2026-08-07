import { describe, it, expect } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

/**
 * Static CSS scope test. We parse the COMPILED CSS (dist/index.css) and assert
 * the isolation contract WITHOUT relying on JSDOM cascade behavior. If the
 * compiled artifact is missing, fall back to the source stylesheet so the test
 * is still meaningful before a build.
 */

const distCss = join(__dirname, "..", "..", "dist", "index.css");
const srcCss = join(__dirname, "..", "..", "src", "client", "bug-reporter.css");
const cssPath = existsSync(distCss) ? distCss : srcCss;
const css = readFileSync(cssPath, "utf8");

/** Strip comments, then split into { selector, body } rules (no @-rules here). */
function parseRules(source: string): { selector: string; body: string }[] {
  const noComments = source.replace(/\/\*[\s\S]*?\*\//g, "");
  const rules: { selector: string; body: string }[] = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(noComments)) !== null) {
    const selector = m[1]!.trim();
    const body = m[2]!.trim();
    if (selector.startsWith("@")) continue;
    rules.push({ selector, body });
  }
  return rules;
}

const rules = parseRules(css);

/** Split a selector list on top-level commas. */
function selectorList(selector: string): string[] {
  return selector
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

describe("compiled CSS scope", () => {
  it("has rules", () => {
    expect(rules.length).toBeGreaterThan(5);
  });

  it("anchors every selector under .rbbr-root", () => {
    const bad: string[] = [];
    for (const { selector } of rules) {
      for (const single of selectorList(selector)) {
        if (!single.startsWith(".rbbr-root")) {
          bad.push(single);
        }
      }
    }
    expect(bad, `unscoped selectors:\n${bad.join("\n")}`).toEqual([]);
  });

  it("uses no :root, html, body, or bare global wildcard selectors", () => {
    const bad: string[] = [];
    for (const { selector } of rules) {
      for (const single of selectorList(selector)) {
        // Forbid the global roots entirely.
        if (/(^|[\s>+~]):root\b/.test(single)) bad.push(`${single} (:root)`);
        if (/(^|[\s>+~])html\b/.test(single)) bad.push(`${single} (html)`);
        if (/(^|[\s>+~])body\b/.test(single)) bad.push(`${single} (body)`);
        // A wildcard is only allowed as a descendant of .rbbr-root
        // (".rbbr-root *", ".rbbr-root *::before"). A leading/bare `*` is not.
        if (/^\*/.test(single.trim())) bad.push(`${single} (leading *)`);
      }
    }
    expect(bad, bad.join("\n")).toEqual([]);
  });

  it("uses only rbbr- prefixed classes", () => {
    const classRe = /\.([a-zA-Z_-][\w-]*)/g;
    const bad = new Set<string>();
    for (const { selector } of rules) {
      let m: RegExpExecArray | null;
      while ((m = classRe.exec(selector)) !== null) {
        const cls = m[1]!;
        if (!cls.startsWith("rbbr-")) bad.add(cls);
      }
    }
    expect([...bad], `non-rbbr classes: ${[...bad].join(", ")}`).toEqual([]);
  });

  it("uses only --rbbr- prefixed custom properties", () => {
    const declRe = /(--[a-zA-Z_-][\w-]*)\s*:/g;
    const bad = new Set<string>();
    let m: RegExpExecArray | null;
    while ((m = declRe.exec(css)) !== null) {
      const prop = m[1]!;
      if (!prop.startsWith("--rbbr-")) bad.add(prop);
    }
    expect([...bad], `non-rbbr custom props: ${[...bad].join(", ")}`).toEqual(
      [],
    );
  });

  it("uses no unscoped attribute selectors", () => {
    // Every `[attr...]` must be attached to a .rbbr-root-anchored compound.
    const bad: string[] = [];
    for (const { selector } of rules) {
      for (const single of selectorList(selector)) {
        if (single.includes("[") && !single.startsWith(".rbbr-root")) {
          bad.push(single);
        }
      }
    }
    expect(bad).toEqual([]);
  });

  it("contains the required root reset and critical isolation declarations", () => {
    const resetRule = rules.find(
      (r) => r.selector.includes(".rbbr-root") && /all\s*:\s*revert/.test(r.body),
    );
    expect(resetRule, "missing `all: revert` reset").toBeTruthy();
    expect(resetRule!.body).toMatch(/box-sizing\s*:\s*border-box\s*!important/);

    const rootRule = rules.find((r) => r.selector.trim() === ".rbbr-root");
    expect(rootRule, "missing `.rbbr-root` rule").toBeTruthy();
    expect(rootRule!.body).toMatch(/position\s*:\s*fixed\s*!important/);
    expect(rootRule!.body).toMatch(/z-index\s*:\s*\d+\s*!important/);
  });
});
