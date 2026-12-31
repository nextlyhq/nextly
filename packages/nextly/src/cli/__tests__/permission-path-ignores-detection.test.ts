/**
 * Agent detection chooses a run's defaults only (no prompts, the `--json` hint), never whether
 * anything is allowed or refused. So nothing on the permission path reads it: not the access
 * decision, not the rule for what `--yes` may answer, not the site door's refusal, not the
 * operation levels the approval rules read.
 *
 * Each of those modules is followed through every module it loads when it runs, transitively,
 * within this package (type-only imports load nothing and are not followed). None may reach the module that reads detection (`cli/render/terminal.ts`), import the
 * telemetry root where `detectAgent` lives, or name `detectAgent` or `AI_AGENT`.
 *
 * What would separate a correct boundary from a broken one: a permission module that imports the
 * detection directly, or through a helper several imports away. The control shows the walk reaches
 * past the entry points, so an empty walk cannot pass for a clean one.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";

import { describe, expect, it } from "vitest";

const SRC = resolve(__dirname, "../..");

/** The modules that decide whether a run, or a caller, may do something. */
const PERMISSION_PATH = [
  "auth/access/decide.ts",
  "auth/access/gate-adapters.ts",
  "cli/render/yes-answers.ts",
  "cli/render/site-flag.ts",
  "operations/levels.ts",
];

/** The module that reads agent detection. */
const DETECTION_MODULE = "cli/render/terminal.ts";

/**
 * Every specifier `source` loads when it runs: `from "…"` and `import("…")`, but not
 * `import type` or `export type`, which TypeScript erases, so they load nothing. A named import
 * with some `type` members still counts: it may load the module for the rest.
 */
function specifiersIn(source: string): string[] {
  const found: string[] = [];
  for (const match of source.matchAll(
    /((?:import|export)\s+type\s[^;]*?from\s+|from\s+|import\s*\(\s*)["']([^"']+)["']/g
  )) {
    if (/^(?:import|export)\s+type\s/.test(match[1])) continue;
    found.push(match[2]);
  }
  return found;
}

/** The file a relative specifier in `from` names, where it is a source file here. */
function resolveRelative(from: string, specifier: string): string | undefined {
  const base = resolve(dirname(from), specifier);
  for (const candidate of [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    resolve(base, "index.ts"),
  ]) {
    if (candidate.endsWith(".ts") || candidate.endsWith(".tsx")) {
      if (existsSync(candidate)) return candidate;
    }
  }
  return undefined;
}

/** Every module `entries` reach through their imports, with each one's bare imports. */
function walk(entries: readonly string[]): Map<string, string[]> {
  const reached = new Map<string, string[]>();
  const queue = entries.map(entry => resolve(SRC, entry));
  while (queue.length > 0) {
    const file = queue.pop();
    if (file === undefined || reached.has(file)) continue;
    const source = readFileSync(file, "utf8");
    const bare: string[] = [];
    for (const specifier of specifiersIn(source)) {
      if (specifier.startsWith(".")) {
        const next = resolveRelative(file, specifier);
        if (next !== undefined) queue.push(next);
      } else {
        bare.push(specifier);
      }
    }
    reached.set(file, bare);
  }
  return reached;
}

/**
 * `file` as named from the source folder, with `/` between its parts on every system: the names
 * compared against are written that way, and Windows backslashes would let `not.toContain` pass
 * on a name it can never match.
 */
function fromSrc(file: string): string {
  return relative(SRC, file).split(sep).join("/");
}

describe("the permission path", () => {
  const reached = walk(PERMISSION_PATH);
  const files = [...reached.keys()].map(fromSrc);

  it("is walked past its entry points (the control)", () => {
    for (const entry of PERMISSION_PATH) expect(files).toContain(entry);
    expect(files.length).toBeGreaterThan(PERMISSION_PATH.length);
    // `decide` reads the caller it is handed, several modules in.
    expect(files).toContain("auth/access/actor.ts");
  });

  it("never reaches the module that reads agent detection", () => {
    expect(files).not.toContain(DETECTION_MODULE);
  });

  it("never imports the telemetry root, where detectAgent lives", () => {
    const importers = [...reached]
      .filter(([, bare]) => bare.includes("@nextlyhq/telemetry"))
      .map(([file]) => fromSrc(file));
    expect(importers).toEqual([]);
  });

  it("never names detectAgent or AI_AGENT", () => {
    const naming = [...reached.keys()]
      .filter(file =>
        /\bdetectAgent\b|\bAI_AGENT\b/.test(readFileSync(file, "utf8"))
      )
      .map(fromSrc);
    expect(naming).toEqual([]);
  });
});
