/**
 * The fit check `nextly plugins add` runs before anything is installed, on
 * packages from the fixture registry: a package that is not a plugin, each
 * reason a declaration does not fit, the earlier version named where the
 * newest does not fit, a package that declares no needs, and the newer
 * version offered for a plugin already added.
 */
import { describe, expect, it } from "vitest";

import { readPluginCatalogue } from "../../../plugins/catalogue/catalogue";
import type { PluginSiteFacts } from "../../../plugins/declaration/fits-site";
import { CliError } from "../../errors/cli-error";
import { FIXTURE_REGISTRY } from "../__tests__/fixtures/plugins/registry";

import {
  checkPluginFits,
  isNextlyPluginManifest,
  newerFittingVersion,
} from "./fit-check";
import { registryPackageOf } from "./registry-read";

const SITE: PluginSiteFacts = {
  nextlyVersion: "0.0.2-alpha.88",
  database: "sqlite",
  plugins: { "@acme/existing": "1.0.0" },
};

/** The fixture package `name`, and its package.json at `version`. */
function fixture(name: string, version: string) {
  const found = registryPackageOf(FIXTURE_REGISTRY[name]);
  return { found, manifest: found.versions[version] ?? {} };
}

/** The refusal `checkPluginFits` throws for `name` at `version`, or what it returned. */
function refusalOf(name: string, version: string, site = SITE) {
  const { found, manifest } = fixture(name, version);
  try {
    return checkPluginFits({ name, version, manifest, site, found });
  } catch (error) {
    if (error instanceof CliError) return error;
    throw error;
  }
}

describe("isNextlyPluginManifest", () => {
  it("takes the keyword or a nextly peer dependency, and nothing else", () => {
    expect(isNextlyPluginManifest({ keywords: ["nextly-plugin"] })).toBe(true);
    expect(isNextlyPluginManifest({ peerDependencies: { nextly: "*" } })).toBe(
      true
    );
    expect(
      isNextlyPluginManifest({
        keywords: ["nextly"],
        dependencies: { nextly: "*" },
      })
    ).toBe(false);
  });
});

describe("checkPluginFits", () => {
  it("refuses a package that is not a Nextly plugin", () => {
    const refused = refusalOf("@acme/not-a-plugin", "1.0.0");
    expect(refused).toBeInstanceOf(CliError);
    expect((refused as CliError).code).toBe("PLUGIN_NOT_A_NEXTLY_PLUGIN");
  });

  it.each([
    ["@acme/needs-newer-nextly", "It needs Nextly >=99.0.0"],
    [
      "@acme/postgres-only",
      "It works with PostgreSQL, and this site uses SQLite.",
    ],
    ["@acme/needs-forms", "It needs the plugin @nextlyhq/plugin-form-builder"],
    ["@acme/conflicts-existing", "It can't run beside @acme/existing"],
  ])("refuses %s, naming why", (name, reason) => {
    const refused = refusalOf(name, "1.0.0");
    expect(refused).toBeInstanceOf(CliError);
    expect((refused as CliError).code).toBe("PLUGIN_DOES_NOT_FIT");
    expect((refused as CliError).why).toContain(reason);
    // Nothing older is published, so no version is offered.
    expect((refused as CliError).next).not.toMatch(/fits this site/);
  });

  it("names the earlier version that fits, and the command that adds it, when the newest does not", () => {
    const refused = refusalOf("@acme/two-versions", "2.0.0") as CliError;
    expect(refused.code).toBe("PLUGIN_DOES_NOT_FIT");
    expect(refused.what).toBe(
      "@acme/two-versions 2.0.0 doesn't fit this site."
    );
    expect(refused.next).toBe(
      "Version 1.0.0 fits this site. Run `nextly plugins add @acme/two-versions@1.0.0` to add it."
    );
  });

  it("leaves a package that declares no needs unchecked, as it is added today", () => {
    const checked = refusalOf("@acme/p", "1.0.0");
    expect(checked).not.toBeInstanceOf(CliError);
    expect(checked).toMatchObject({ fit: "unchecked" });
  });

  it("fits a declaration that fits", () => {
    expect(
      refusalOf("@acme/postgres-only", "1.0.0", {
        ...SITE,
        database: "postgresql",
      })
    ).toMatchObject({ fit: { fits: true } });
  });
});

describe("the versions offered in place of the one asked for", () => {
  /** A version that fits by its declaration and says it is a plugin, unless `plugin` is false. */
  const version = (number: string, core: string, plugin = true) => ({
    name: "@acme/mixed",
    version: number,
    ...(plugin ? { keywords: ["nextly-plugin"] } : {}),
    nextly: { format: 1, core, databases: ["sqlite"] },
  });
  const mixed = registryPackageOf({
    name: "@acme/mixed",
    "dist-tags": { latest: "3.0.0" },
    versions: {
      "1.0.0": version("1.0.0", ">=0.0.2-alpha.0"),
      // Fits by its declaration, but `add` would refuse it: not a Nextly plugin.
      "2.0.0": version("2.0.0", ">=0.0.2-alpha.0", false),
      "3.0.0": version("3.0.0", ">=99.0.0"),
    },
  });

  it("are only versions add itself would take: an earlier one that isn't a plugin is passed over", () => {
    let refused: unknown;
    try {
      checkPluginFits({
        name: "@acme/mixed",
        version: "3.0.0",
        manifest: mixed.versions["3.0.0"] ?? {},
        site: SITE,
        found: mixed,
      });
    } catch (error) {
      refused = error;
    }
    expect(refused).toMatchObject({
      code: "PLUGIN_DOES_NOT_FIT",
      next: expect.stringContaining("@acme/mixed@1.0.0"),
    });
  });

  it("offers no newer version add would refuse", () => {
    expect(newerFittingVersion(mixed, "1.0.0", SITE)).toBeUndefined();
  });
});

describe("newerFittingVersion", () => {
  it("names the newest version after the one added that fits, and none when it is the newest", () => {
    const { found } = fixture("@acme/existing", "1.0.0");
    expect(newerFittingVersion(found, "1.0.0", SITE)).toBe("1.1.0");
    expect(newerFittingVersion(found, "1.1.0", SITE)).toBeUndefined();
  });

  it("passes over a newer version that does not fit", () => {
    const { found } = fixture("@acme/two-versions", "1.0.0");
    expect(newerFittingVersion(found, "1.0.0", SITE)).toBeUndefined();
  });
});

describe("an archived Labs plugin", () => {
  /** Two Labs plugins: Charts archived, Maps not. */
  const catalogue = readPluginCatalogue({
    format: 1,
    plugins: [
      {
        package: "@nextly-labs/charts",
        shortName: "charts",
        description: "Charts on a page",
        archived: { reason: "Nextly's own charts do this now." },
      },
      {
        package: "@nextly-labs/maps",
        shortName: "maps",
        description: "Maps on a page",
      },
    ],
  });
  /** A package.json that fits SITE, so only the archived mark can refuse it. */
  const fitting = {
    keywords: ["nextly-plugin"],
    nextly: { format: 1, core: ">=0.0.1", databases: ["sqlite"] },
  };

  it("is refused before anything is installed, with the reason it was archived", () => {
    let refused: unknown;
    try {
      checkPluginFits({
        name: "@nextly-labs/charts",
        version: "0.0.4",
        manifest: fitting,
        site: SITE,
        catalogue,
      });
    } catch (error) {
      refused = error;
    }
    expect(refused).toBeInstanceOf(CliError);
    expect((refused as CliError).code).toBe("PLUGIN_ARCHIVED");
    expect((refused as CliError).what).toBe(
      "@nextly-labs/charts is archived, so it can't be added."
    );
    expect((refused as CliError).why).toBe(
      "Nextly's own charts do this now. Nothing was installed or changed."
    );
  });

  it("leaves a Labs plugin that isn't archived to its fit, as before", () => {
    expect(
      checkPluginFits({
        name: "@nextly-labs/maps",
        version: "0.0.4",
        manifest: fitting,
        site: SITE,
        catalogue,
      })
    ).toMatchObject({ fit: { fits: true } });
  });
});
