/**
 * This site reads nextly from its source, by the paths in `tsconfig.json`. The seed loads
 * `nextly.config.ts` through tsx as CommonJS, and nextly exports its subpaths for `import` only, so
 * a subpath no path leads to its source stops the seed, and with it every browser suite.
 */
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const APP = fileURLToPath(new URL("../../", import.meta.url));
const NEXTLY = resolve(APP, "../../packages/nextly");

/** The app's `paths`; its comments each have a line of their own. */
const { paths } = (
  JSON.parse(
    readFileSync(join(APP, "tsconfig.json"), "utf8").replace(
      /^\s*\/\/.*$/gm,
      ""
    )
  ) as { compilerOptions: { paths: Record<string, string[]> } }
).compilerOptions;

type Target = string | { import?: Target; default?: Target } | undefined;
/** The file an export names for `import`. */
const builtFile = (target: Target): string | undefined =>
  typeof target === "object"
    ? builtFile(target.import ?? target.default)
    : target;

const { exports } = JSON.parse(
  readFileSync(join(NEXTLY, "package.json"), "utf8")
) as { exports: Record<string, Target> };

/** Each subpath nextly publishes as code, with the source it is built from. */
const subpaths = Object.entries(exports).flatMap(([subpath, target]) => {
  const built = /^\.\/dist\/(.+)\.mjs$/.exec(builtFile(target) ?? "");
  return subpath === "." || !built?.[1]
    ? []
    : [{ name: `nextly${subpath.slice(1)}`, source: `src/${built[1]}` }];
});

const found = (stem: string): string | undefined =>
  [stem, `${stem}.ts`, `${stem}.tsx`, join(stem, "index.ts")].find(
    file => /\.tsx?$/.test(file) && existsSync(file)
  );

/** The file `name` leads to by the app's paths: its own one, or the one for all the rest. */
const ledTo = (name: string): string | undefined => {
  const own = paths[name]?.[0];
  const rest = paths["nextly/*"]?.[0] ?? "";
  return found(
    resolve(APP, own ?? rest.replace("*", name.slice("nextly/".length)))
  );
};

describe("the paths this site reads nextly's source by", () => {
  it("looks at nextly's subpaths", () => {
    expect(subpaths.map(({ name }) => name)).toContain("nextly/agent-tools");
    expect(subpaths.length).toBeGreaterThan(50);
  });

  it.each(subpaths)("lead $name to its source", ({ name, source }) => {
    const file = found(join(NEXTLY, source));
    expect(file, `nextly has no ${source}.ts`).toBeDefined();
    expect(
      ledTo(name),
      `add "${name}" to "paths" in apps/playground/tsconfig.json`
    ).toBe(file);
  });
});
