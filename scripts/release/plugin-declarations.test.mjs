import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  checkCommand,
  declarationMismatches,
  stampPluginDeclarations,
} from "./plugin-declarations.mjs";

let base;

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "plugin-declarations-"));
});

afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

/** A package.json as the repository writes one: two spaces and a closing newline. */
const manifestText = pkg => `${JSON.stringify(pkg, null, 2)}\n`;

/** A plugin package at `version`, declaring `nextly` (or nothing). */
function plugin(dir, pkg) {
  mkdirSync(join(base, "packages", dir), { recursive: true });
  writeFileSync(join(base, "packages", dir, "package.json"), manifestText(pkg));
}

const read = dir =>
  JSON.parse(readFileSync(join(base, "packages", dir, "package.json"), "utf8"));

/**
 * A repository just after `changeset version` moved every package from alpha.88 to alpha.89: SEO
 * declares the release floor and works with the Page Builder, the Page Builder declares the floor
 * and requires a package outside Nextly's scope, Forms keeps a fixed floor of its own, a private
 * plugin and one with no declaration are left alone, and the catalogue lists SEO and the Page
 * Builder.
 */
function repository(version = "0.0.2-alpha.89") {
  const declared = (core, plugins) => ({
    format: 1,
    core,
    databases: ["postgresql", "mysql", "sqlite"],
    ...(plugins ? { plugins } : {}),
  });
  plugin("plugin-seo", {
    name: "@nextlyhq/plugin-seo",
    version,
    description: "SEO",
    nextly: {
      ...declared(">=0.0.2-alpha.88", {
        worksWith: { "@nextlyhq/plugin-page-builder": ">=0.0.2-alpha.88" },
      }),
      // Where it shows in the admin: no range in it, so a stamp leaves it as written.
      admin: {
        pages: [{ path: "overview", place: "standalone" }],
        main: "overview",
        setup: "overview",
        icon: "Search",
        tint: "blue",
      },
    },
  });
  plugin("plugin-page-builder", {
    name: "@nextlyhq/plugin-page-builder",
    version,
    description: "Pages",
    nextly: declared(">=0.0.2-alpha.88", {
      requires: { "@acme/fonts": "^2.0.0" },
    }),
  });
  plugin("plugin-form-builder", {
    name: "@nextlyhq/plugin-form-builder",
    version,
    description: "Forms",
    nextly: declared(">=0.0.2-alpha.21"),
  });
  plugin("plugin-commerce", {
    name: "@nextlyhq/plugin-commerce",
    version,
    private: true,
    nextly: declared(">=0.0.2-alpha.1"),
  });
  plugin("plugin-accounts", {
    name: "@nextlyhq/plugin-accounts",
    version,
    description: "Accounts",
  });
  plugin("nextly", { name: "nextly", version });
  const catalogue = join(base, "packages/nextly/src/plugins/catalogue");
  mkdirSync(catalogue, { recursive: true });
  writeFileSync(
    join(catalogue, "sources.json"),
    JSON.stringify({
      plugins: [
        { package: "@nextlyhq/plugin-seo", shortName: "seo" },
        { package: "@nextlyhq/plugin-page-builder", shortName: "page-builder" },
      ],
    })
  );
  writeFileSync(join(catalogue, "catalogue.json"), "{}\n");
}

/** The fixed floors this fixture keeps, as the script is told them. */
const FIXED = new Set(["@nextlyhq/plugin-form-builder"]);

describe("stamping the plugins' declarations with the release", () => {
  it("sets each release floor and each range naming one of Nextly's packages to the version being cut", async () => {
    repository();

    expect(await stampPluginDeclarations(base, { fixedFloor: FIXED })).toEqual([
      "packages/plugin-page-builder/package.json",
      "packages/plugin-seo/package.json",
    ]);

    expect(read("plugin-seo").nextly.core).toBe(">=0.0.2-alpha.89");
    expect(read("plugin-seo").nextly.plugins.worksWith).toEqual({
      "@nextlyhq/plugin-page-builder": ">=0.0.2-alpha.89",
    });
    expect(read("plugin-page-builder").nextly.core).toBe(">=0.0.2-alpha.89");
    // A package outside Nextly's scope keeps the range its author gave.
    expect(read("plugin-page-builder").nextly.plugins.requires).toEqual({
      "@acme/fonts": "^2.0.0",
    });
    // A fixed floor, a private package and one with no declaration are left as they are.
    expect(read("plugin-form-builder").nextly.core).toBe(">=0.0.2-alpha.21");
    expect(read("plugin-commerce").nextly.core).toBe(">=0.0.2-alpha.1");
    expect(read("plugin-accounts").nextly).toBeUndefined();
  });

  it("pins each companion of Nextly's own to exactly the version being cut, and leaves another's range", async () => {
    repository();
    // The Page Builder brings its renderer beside it, which must be the copy
    // its own dependency names: the same version, never a range.
    const pages = read("plugin-page-builder");
    plugin("plugin-page-builder", {
      ...pages,
      nextly: {
        ...pages.nextly,
        companions: {
          "@nextlyhq/blocks-react": "0.0.2-alpha.88",
          "@acme/icons": "^1.0.0",
        },
      },
    });
    plugin("blocks-react", {
      name: "@nextlyhq/blocks-react",
      version: "0.0.2-alpha.89",
    });

    expect(declarationMismatches(base, { fixedFloor: FIXED })).toContainEqual({
      path: "packages/plugin-page-builder/package.json",
      field: "nextly.companions.@nextlyhq/blocks-react",
      range: "0.0.2-alpha.88",
      wants: "0.0.2-alpha.89",
    });
    await stampPluginDeclarations(base, { fixedFloor: FIXED });
    expect(read("plugin-page-builder").nextly.companions).toEqual({
      "@nextlyhq/blocks-react": "0.0.2-alpha.89",
      "@acme/icons": "^1.0.0",
    });
  });

  it("rebuilds the catalogue from the stamped declarations", async () => {
    repository();
    await stampPluginDeclarations(base, { fixedFloor: FIXED });

    const catalogue = JSON.parse(
      readFileSync(
        join(base, "packages/nextly/src/plugins/catalogue/catalogue.json"),
        "utf8"
      )
    );
    expect(
      catalogue.plugins.map(entry => [entry.package, entry.nextly.core])
    ).toEqual([
      ["@nextlyhq/plugin-seo", ">=0.0.2-alpha.89"],
      ["@nextlyhq/plugin-page-builder", ">=0.0.2-alpha.89"],
    ]);
  });

  it("changes nothing else in a package.json, and nothing on a second run", async () => {
    repository();
    const before = read("plugin-seo");
    await stampPluginDeclarations(base, { fixedFloor: FIXED });

    expect(
      readFileSync(join(base, "packages/plugin-seo/package.json"), "utf8")
    ).toBe(
      manifestText({
        ...before,
        nextly: {
          ...before.nextly,
          core: ">=0.0.2-alpha.89",
          plugins: {
            worksWith: { "@nextlyhq/plugin-page-builder": ">=0.0.2-alpha.89" },
          },
        },
      })
    );
    // A second version step (the release bot updating an open Version PR) changes nothing more:
    // no package.json and not the catalogue.
    const catalogue = () =>
      readFileSync(
        join(base, "packages/nextly/src/plugins/catalogue/catalogue.json"),
        "utf8"
      );
    const once = catalogue();
    expect(await stampPluginDeclarations(base, { fixedFloor: FIXED })).toEqual(
      []
    );
    expect(catalogue()).toBe(once);
  });
});

describe("the guard on the plugins' declarations", () => {
  it("names each range that is not the release's floor", () => {
    repository();

    expect(declarationMismatches(base, { fixedFloor: FIXED })).toEqual([
      {
        path: "packages/plugin-page-builder/package.json",
        field: "nextly.core",
        range: ">=0.0.2-alpha.88",
        wants: ">=0.0.2-alpha.89",
      },
      {
        path: "packages/plugin-seo/package.json",
        field: "nextly.core",
        range: ">=0.0.2-alpha.88",
        wants: ">=0.0.2-alpha.89",
      },
      {
        path: "packages/plugin-seo/package.json",
        field: "nextly.plugins.worksWith.@nextlyhq/plugin-page-builder",
        range: ">=0.0.2-alpha.88",
        wants: ">=0.0.2-alpha.89",
      },
    ]);
  });

  it("fails the check on a stale range, saying which and both versions", () => {
    repository();
    const errors = [];

    expect(
      checkCommand(base, {
        fixedFloor: FIXED,
        log: () => {},
        error: message => errors.push(message),
      })
    ).toBe(1);
    expect(errors.join("\n")).toContain("packages/plugin-seo/package.json");
    expect(errors.join("\n")).toContain(">=0.0.2-alpha.88");
    expect(errors.join("\n")).toContain(">=0.0.2-alpha.89");
  });

  it("passes the check once the declarations are stamped", async () => {
    repository();
    await stampPluginDeclarations(base, { fixedFloor: FIXED });

    expect(
      checkCommand(base, { fixedFloor: FIXED, log: () => {}, error: () => {} })
    ).toBe(0);
  });

  it("passes on this repository as it is, so stamping changes nothing today", () => {
    expect(declarationMismatches()).toEqual([]);
  });
});

describe("the version step", () => {
  it("stamps the plugins' declarations, then checks them, after the skills and before the lockfile is refreshed", () => {
    const script = JSON.parse(
      readFileSync(new URL("../../package.json", import.meta.url), "utf8")
    ).scripts["release:version"];
    const steps = script.split("&&").map(step => step.trim());

    const at = step => steps.indexOf(step);
    expect(at("node scripts/release/plugin-declarations.mjs stamp")).toBe(
      at("node scripts/release/skills-version.mjs check") + 1
    );
    expect(at("node scripts/release/plugin-declarations.mjs check")).toBe(
      at("node scripts/release/plugin-declarations.mjs stamp") + 1
    );
    expect(at("pnpm install --no-frozen-lockfile")).toBeGreaterThan(
      at("node scripts/release/plugin-declarations.mjs check")
    );
  });
});
