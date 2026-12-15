/**
 * Whether a plugin package's declaration fits a site: each reason it does
 * not, named on its own, and a declaration that meets every one fits.
 */
import { describe, expect, it } from "vitest";

import { pluginFitsSite, type PluginSiteFacts } from "./fits-site";
import type { PluginPackageDeclaration } from "./format";
import type { PluginPackageDeclarationReading } from "./read";

/** A site on Nextly 0.0.2-alpha.90 with SQLite and the Page Builder 0.0.2-alpha.90. */
const SITE: PluginSiteFacts = {
  nextlyVersion: "0.0.2-alpha.90",
  database: "sqlite",
  plugins: { "@nextlyhq/plugin-page-builder": "0.0.2-alpha.90" },
};

/** A declaration that fits `SITE`, with `extra` laid over it. */
function declared(
  extra: Partial<PluginPackageDeclaration> = {}
): PluginPackageDeclarationReading {
  return {
    kind: "declared",
    declaration: {
      format: 1,
      core: ">=0.0.2-alpha.88",
      databases: ["postgresql", "mysql", "sqlite"],
      ...extra,
    },
  };
}

/** The kinds of the reasons a reading does not fit `site`, or "fits". */
function kindsFor(
  reading: PluginPackageDeclarationReading,
  site: PluginSiteFacts = SITE
): string[] | "fits" {
  const fit = pluginFitsSite(reading, site);
  return fit.fits ? "fits" : fit.reasons.map(reason => reason.kind);
}

describe("pluginFitsSite", () => {
  it("fits a declaration whose Nextly range, databases and plugins the site meets", () => {
    expect(
      kindsFor(
        declared({
          plugins: {
            requires: { "@nextlyhq/plugin-page-builder": ">=0.0.2-alpha.88" },
            conflicts: ["@acme/other-seo"],
          },
        })
      )
    ).toBe("fits");
  });

  it("does not fit a Nextly the declaration's range leaves out, naming both", () => {
    const fit = pluginFitsSite(declared({ core: ">=0.0.2-alpha.95" }), SITE);
    expect(fit).toEqual({
      fits: false,
      reasons: [
        {
          kind: "core",
          message:
            "It needs Nextly >=0.0.2-alpha.95, and this site has 0.0.2-alpha.90.",
        },
      ],
    });
  });

  it.each([
    ["the release the floor names", "0.0.2-alpha.89", true],
    ["a later alpha, numbered past 99", "0.0.2-alpha.100", true],
    ["an alpha of a later version", "0.0.3-alpha.0", true],
    ["the alpha before", "0.0.2-alpha.88", false],
  ])(
    "reads a release floor with prereleases in range: %s",
    (_case, nextlyVersion, fits) => {
      // The floor the release stamps (`>=<version>`), against a site on an alpha: prereleases
      // count as in range, compared by their numbers rather than as text.
      expect(
        pluginFitsSite(declared({ core: ">=0.0.2-alpha.89" }), {
          ...SITE,
          nextlyVersion,
        }).fits
      ).toBe(fits);
    }
  );

  it("does not fit a database the declaration doesn't list", () => {
    const fit = pluginFitsSite(declared({ databases: ["postgresql"] }), SITE);
    expect(fit).toEqual({
      fits: false,
      reasons: [
        {
          kind: "database",
          message: "It works with PostgreSQL, and this site uses SQLite.",
        },
      ],
    });
  });

  it("leaves the database unchecked where the site's isn't known", () => {
    // No DB_DIALECT and no DATABASE_URL: nothing to hold the list against.
    expect(
      kindsFor(declared({ databases: ["postgresql"] }), {
        ...SITE,
        database: undefined,
      })
    ).toBe("fits");
  });

  it("does not fit while a plugin it requires is missing from the site", () => {
    const fit = pluginFitsSite(
      declared({ plugins: { requires: { "@nextlyhq/plugin-seo": "*" } } }),
      SITE
    );
    expect(fit).toEqual({
      fits: false,
      reasons: [
        {
          kind: "requires-missing",
          message:
            "It needs the plugin @nextlyhq/plugin-seo, which this site doesn't have.",
        },
      ],
    });
  });

  it("does not fit while a plugin it requires is outside the range it needs", () => {
    const fit = pluginFitsSite(
      declared({
        plugins: {
          requires: { "@nextlyhq/plugin-page-builder": ">=0.0.3" },
        },
      }),
      SITE
    );
    expect(fit).toEqual({
      fits: false,
      reasons: [
        {
          kind: "requires-version",
          message:
            "It needs @nextlyhq/plugin-page-builder >=0.0.3, and this site has 0.0.2-alpha.90.",
        },
      ],
    });
  });

  it("does not fit beside a plugin it works with whose version is outside the range it accepts", () => {
    // A site's start refuses the pair (`validatePluginVersions`), so search says so first.
    const fit = pluginFitsSite(
      declared({
        plugins: {
          worksWith: { "@nextlyhq/plugin-page-builder": ">=0.0.2-alpha.91" },
        },
      }),
      SITE
    );
    expect(fit).toEqual({
      fits: false,
      reasons: [
        {
          kind: "works-with-version",
          message:
            "It works with @nextlyhq/plugin-page-builder >=0.0.2-alpha.91, and this site has 0.0.2-alpha.90.",
        },
      ],
    });
  });

  it("fits without a plugin it works with, or with one in the range it accepts", () => {
    // A plugin it works with is optional: absent, or in range, it fits.
    expect(
      kindsFor(
        declared({
          plugins: {
            worksWith: {
              "@nextlyhq/plugin-seo": ">=9.0.0",
              "@nextlyhq/plugin-page-builder": ">=0.0.2-alpha.88",
            },
          },
        })
      )
    ).toBe("fits");
  });

  it("does not fit beside a plugin it says it can't run with", () => {
    const fit = pluginFitsSite(
      declared({
        plugins: { conflicts: ["@nextlyhq/plugin-page-builder"] },
      }),
      SITE
    );
    expect(fit).toEqual({
      fits: false,
      reasons: [
        {
          kind: "conflicts",
          message:
            "It can't run beside @nextlyhq/plugin-page-builder, which this site has.",
        },
      ],
    });
  });

  it("names every reason at once, in the order a person fixes them", () => {
    expect(
      kindsFor(
        declared({
          core: ">=1.0.0",
          databases: ["mysql"],
          plugins: {
            requires: { "@nextlyhq/plugin-seo": "*" },
            conflicts: ["@nextlyhq/plugin-page-builder"],
          },
        })
      )
    ).toEqual(["core", "database", "requires-missing", "conflicts"]);
  });

  it("does not fit a declaration in a format this Nextly doesn't read", () => {
    expect(pluginFitsSite({ kind: "newer-format", format: 2 }, SITE)).toEqual({
      fits: false,
      reasons: [{ kind: "newer-format", message: "It needs a newer Nextly." }],
    });
  });

  it("does not fit a declaration that can't be read", () => {
    expect(
      pluginFitsSite(
        { kind: "invalid", of: "declaration", problems: ["nextly.core: x"] },
        SITE
      )
    ).toEqual({
      fits: false,
      reasons: [
        { kind: "unreadable", message: "Its declaration can't be read." },
      ],
    });
  });

  it.each([
    { kind: "none" } as const,
    {
      kind: "registration",
      registration: { export: "seoPlugin" },
    } as const,
  ])("does not fit a package with no declaration to check ($kind)", reading => {
    expect(pluginFitsSite(reading, SITE)).toEqual({
      fits: false,
      reasons: [
        {
          kind: "no-declaration",
          message: "It has no declaration to check.",
        },
      ],
    });
  });
});
