/**
 * What `nextly upgrade` writes into a project's package.json: every Nextly
 * package at one exact version, a plugin added with a caret range included,
 * and every other dependency as it was.
 */
import { describe, expect, it } from "vitest";

import { declaredNextlyPackages, withVersions } from "../project-packages";

describe("withVersions", () => {
  // A caret over a prerelease is met by a stable release of the same version,
  // which a fresh resolution would install in place of the alpha line.
  it("declares each Nextly package at exactly the version, carets included, and leaves the rest", () => {
    const text = `${JSON.stringify(
      {
        dependencies: {
          nextly: "0.0.2-alpha.90",
          "@nextlyhq/plugin-page-builder": "^0.0.2-alpha.90",
          "@acme/helper": "^1.0.0",
        },
        devDependencies: { "@nextlyhq/eslint-plugin": "~0.0.2-alpha.90" },
      },
      null,
      2
    )}\n`;
    const packages = declaredNextlyPackages(JSON.parse(text));
    const written = JSON.parse(
      withVersions(text, packages, "0.0.2-alpha.91")
    ) as Record<string, Record<string, string>>;
    expect(written).toEqual({
      dependencies: {
        nextly: "0.0.2-alpha.91",
        "@nextlyhq/plugin-page-builder": "0.0.2-alpha.91",
        "@acme/helper": "^1.0.0",
      },
      devDependencies: { "@nextlyhq/eslint-plugin": "0.0.2-alpha.91" },
    });
  });
});
