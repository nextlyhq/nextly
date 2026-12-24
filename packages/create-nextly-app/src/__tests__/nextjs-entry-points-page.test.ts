/**
 * The Next.js entry points page recommends one way to set up `next.config`, and a new app is
 * generated that way. The page's recommended config and the config `create-nextly-app` writes
 * for a new app must import the same helpers from `nextly/next` and resolve the same cache
 * handlers; the page also names `withNextly()` as the shortcut that sets most of them at once.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { buildNextConfigTemplate } from "../generators/next-config";
import type { DatabaseConfig } from "../types";

const PAGE = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../../docs/api-reference/nextjs-entry-points.mdx"
);

const postgres: DatabaseConfig = {
  type: "postgresql",
  adapter: "@nextlyhq/adapter-postgres",
  databaseDriver: "pg",
  connectionUrl: "postgresql://localhost/test",
  envExample: "postgresql://localhost/test",
};

/** The recommended config: the first `ts` code block under the page's "Recommended `next.config`" heading. */
function recommendedConfig(page: string): string {
  const section = page.split(/^## Recommended `next\.config`\s*$/m)[1];
  if (section === undefined)
    throw new Error("the page has no 'Recommended `next.config`' section");
  const block = /```ts[^\n]*\n([\s\S]*?)```/.exec(section);
  if (!block) throw new Error("the recommended section holds no ts code block");
  return block[1];
}

/** The helpers a config imports from `nextly/next`, sorted. */
function helpersOf(config: string): string[] {
  const imported = /import \{([^}]*)\} from "nextly\/next";/.exec(config);
  return (imported?.[1] ?? "")
    .split(",")
    .map(name => name.trim())
    .filter(Boolean)
    .sort();
}

/** The `nextly` subpaths a config resolves with `require.resolve`, sorted. */
function resolvedOf(config: string): string[] {
  return [...config.matchAll(/require\.resolve\("(nextly\/[^"]+)"\)/g)]
    .map(match => match[1])
    .sort();
}

describe("the Next.js entry points page's recommended next.config", () => {
  const page = readFileSync(PAGE, "utf8");
  const generated = buildNextConfigTemplate(postgres);

  it("imports the same nextly/next helpers a new app is generated with", () => {
    const helpers = helpersOf(generated);
    expect(helpers.length).toBeGreaterThan(0);
    expect(helpersOf(recommendedConfig(page))).toEqual(helpers);
  });

  it("resolves the same cache handlers a new app is generated with", () => {
    const resolved = resolvedOf(generated);
    expect(resolved).toEqual(["nextly/cache-handler", "nextly/cache-handlers"]);
    expect(resolvedOf(recommendedConfig(page))).toEqual(resolved);
  });

  it("names withNextly() as the shortcut, outside the recommended config", () => {
    expect(recommendedConfig(page)).not.toContain("withNextly");
    expect(page).toMatch(
      /`withNextly\(\)`[^\n]*shortcut|shortcut[^\n]*`withNextly\(\)`/
    );
  });
});
