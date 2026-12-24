// Every Vitest config in the repository keeps no transformed modules for the
// next run, through the one setting in `vitest-module-cache.mjs`, which says
// why: a cached module keeps importing the file an import used to resolve to.
//
// Read from each config's parse: loading forty configs would start their
// plugins. The scan states its reach (nextly's config is among those read) and
// is shown a config that reads the setting by another path, one that imports
// it without passing it, one that passes it under another name, and one that
// overrides it after passing it.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

import {
  literalText,
  parseSource,
  walk,
} from "@nextlyhq/module-specifiers/parse-source";
import { describe, expect, it } from "vitest";

import { fsModuleCache } from "./vitest-module-cache.mjs";

const ROOT = join(import.meta.dirname, "..");
const SETTING = join(ROOT, "scripts", "vitest-module-cache.mjs");
const NAME = "fsModuleCache";

/** Whether `node` is a property named `fsModuleCache`, in any spelling of the key. */
const namesSetting = node =>
  node.type === "Property" &&
  (node.key.name === NAME || literalText(node.key) === NAME);

/** The object literal the config's `test` key holds, at the top of `defineConfig({ ... })`. */
function testOptionsOf(program) {
  let options = null;
  walk(program, node => {
    if (
      options === null &&
      node.type === "CallExpression" &&
      node.callee.name === "defineConfig" &&
      node.arguments[0]?.type === "ObjectExpression"
    ) {
      const test = node.arguments[0].properties.find(
        each => each.type === "Property" && each.key.name === "test"
      );
      if (test?.value.type === "ObjectExpression") options = test.value;
    }
  });
  return options;
}

/**
 * What is wrong with how the config at `file` (relative to the root) takes the
 * setting: not imported as `fsModuleCache` from `vitest-module-cache.mjs`; not
 * passed to `test` as `fsModuleCache`; or given another value anywhere in the
 * file, or a spread after it in `test` that could.
 */
export function moduleCacheProblems(source, file) {
  const { program } = parseSource(source, file);
  const fromSetting = program.body.some(
    node =>
      node.type === "ImportDeclaration" &&
      resolve(ROOT, dirname(file), node.source.value) === SETTING &&
      node.specifiers.some(
        each => each.imported?.name === NAME && each.local.name === NAME
      )
  );
  const options = testOptionsOf(program)?.properties ?? [];
  const passed = options.findIndex(
    each => namesSetting(each) && each.shorthand
  );
  let overridden = options
    .slice(passed + 1)
    .some(each => each.type === "SpreadElement");
  walk(program, node => {
    if (namesSetting(node) && node !== options[passed]) overridden = true;
  });
  return [
    !fromSetting &&
      `does not import ${NAME} from ${relative(join(ROOT, dirname(file)), SETTING)}`,
    passed === -1 && `does not pass ${NAME} in its test options`,
    passed !== -1 &&
      overridden &&
      `gives ${NAME} another value after the shared one`,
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

  describe("reports a config that", () => {
    const file = "packages/telemetry/vitest.config.ts";
    const IMPORT =
      'import { fsModuleCache } from "../../scripts/vitest-module-cache.mjs";\n';
    const config = test =>
      `${IMPORT}export default defineConfig({ test: { ${test} } });\n`;

    it("passes it as required (the control)", () => {
      expect(
        moduleCacheProblems(config("fsModuleCache, globals: true"), file)
      ).toEqual([]);
    });

    it("reads the setting by another path", () => {
      expect(
        moduleCacheProblems(
          config("fsModuleCache").replace("../../scripts", "../scripts"),
          file
        )
      ).toEqual([
        "does not import fsModuleCache from ../../scripts/vitest-module-cache.mjs",
      ]);
    });

    it("imports it without passing it, or passes it under another name", () => {
      expect(moduleCacheProblems(config("globals: true"), file)).toEqual([
        "does not pass fsModuleCache in its test options",
      ]);
      expect(
        moduleCacheProblems(
          config("fsModuleCache: off").replace(
            "{ fsModuleCache }",
            "{ fsModuleCache as off }"
          ),
          file
        )
      ).toEqual([
        "does not import fsModuleCache from ../../scripts/vitest-module-cache.mjs",
        "does not pass fsModuleCache in its test options",
      ]);
    });

    it("overrides it after passing it, by a key, a spread, or a project's own test options", () => {
      const overridden = [
        "gives fsModuleCache another value after the shared one",
      ];
      expect(
        moduleCacheProblems(config("fsModuleCache, fsModuleCache: true"), file)
      ).toEqual(overridden);
      expect(
        moduleCacheProblems(
          config("fsModuleCache, ...{ fsModuleCache: true }"),
          file
        )
      ).toEqual(overridden);
      expect(
        moduleCacheProblems(config("fsModuleCache, ...cached"), file)
      ).toEqual(overridden);
      expect(
        moduleCacheProblems(
          config(
            'fsModuleCache, projects: [{ test: { name: "a", "fsModuleCache": true } }]'
          ),
          file
        )
      ).toEqual(overridden);
    });
  });
});
