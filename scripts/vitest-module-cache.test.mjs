// Every Vitest config in the repository keeps no transformed modules for the
// next run, through the one setting in `vitest-module-cache.mjs`, which says
// why: a cached module keeps importing the file an import used to resolve to.
//
// Read from each config's source: loading forty configs would start their
// plugins. The scan states its reach (nextly's config is among those read) and
// is shown a config that reads the setting by another path, one that imports
// it without passing it, and one that passes it under another name.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { fsModuleCache } from "./vitest-module-cache.mjs";

const ROOT = join(import.meta.dirname, "..");
const SETTING = join(ROOT, "scripts", "vitest-module-cache.mjs");

/**
 * What is wrong with how the config at `file` (relative to the root) takes the
 * setting: not imported from `vitest-module-cache.mjs`, or not passed to
 * `test` as `fsModuleCache`.
 */
export function moduleCacheProblems(source, file) {
  const imported = [
    ...source.matchAll(/^import \{ fsModuleCache \} from "([^"]+)";$/gm),
  ].map(match => match[1]);
  const fromSetting = imported.some(
    specifier => resolve(ROOT, dirname(file), specifier) === SETTING
  );
  return [
    !fromSetting &&
      `does not import fsModuleCache from ${relative(join(ROOT, dirname(file)), SETTING)}`,
    !/^ {2}test: \{\n {4}fsModuleCache,$/m.test(source) &&
      "does not pass fsModuleCache first in its test options",
  ].filter(Boolean);
}

/**
 * Every tracked Vitest config but the templates': a template is a project a
 * user scaffolds, whose test settings are theirs to choose.
 */
function vitestConfigs() {
  return execFileSync("git", ["ls-files", "*vitest*.config.*"], {
    cwd: ROOT,
    encoding: "utf8",
  })
    .split("\n")
    .filter(file => file && !file.startsWith("templates/"));
}

describe("Vitest's module cache", () => {
  it("is off", () => {
    expect(fsModuleCache).toBe(false);
  });

  it("is turned off by every config through the one setting", () => {
    const configs = vitestConfigs();
    expect(configs).toContain("packages/nextly/vitest.config.ts");
    expect(configs).toContain("vitest.config.ts");
    const problems = configs.flatMap(file =>
      moduleCacheProblems(readFileSync(join(ROOT, file), "utf8"), file).map(
        problem => `${file}: ${problem}`
      )
    );
    expect(problems).toEqual([]);
  });

  it("reports a setting read by another path, one imported and not passed, and one passed under another name", () => {
    const file = "packages/telemetry/vitest.config.ts";
    const passes =
      "export default defineConfig({\n  test: {\n    fsModuleCache,\n";
    expect(
      moduleCacheProblems(
        `import { fsModuleCache } from "../scripts/vitest-module-cache.mjs";\n${passes}`,
        file
      )
    ).toEqual([
      "does not import fsModuleCache from ../../scripts/vitest-module-cache.mjs",
    ]);
    expect(
      moduleCacheProblems(
        'import { fsModuleCache } from "../../scripts/vitest-module-cache.mjs";\nexport default defineConfig({\n  test: {\n    globals: true,\n',
        file
      )
    ).toEqual(["does not pass fsModuleCache first in its test options"]);
    expect(
      moduleCacheProblems(
        'import { fsModuleCache as off } from "../../scripts/vitest-module-cache.mjs";\nexport default defineConfig({\n  test: {\n    fsModuleCache: off,\n',
        file
      )
    ).toEqual([
      "does not import fsModuleCache from ../../scripts/vitest-module-cache.mjs",
      "does not pass fsModuleCache first in its test options",
    ]);
  });
});
