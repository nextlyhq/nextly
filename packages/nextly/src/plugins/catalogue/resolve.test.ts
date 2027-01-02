/**
 * A name given for a plugin: a short name resolves only through the
 * catalogue, with or without a version, an unknown one is refused, and
 * anything else is a package or a location, passed on as given.
 */
import { describe, expect, it } from "vitest";

import {
  pluginNameUnreadable,
  pluginShortNameUnknown,
} from "../../cli/errors/areas/plugins";

import { pluginLookAlike } from "./look-alike";
import { readPluginName, resolvePluginName } from "./resolve";
import { pluginTierOf } from "./tier";

/** The package a name resolves to through the catalogue, with its version. */
function catalogued(name: string) {
  const resolved = resolvePluginName(name);
  return resolved.kind === "catalogue"
    ? { package: resolved.entry.package, version: resolved.version }
    : resolved;
}

describe("resolving a short name", () => {
  it.each([
    ["seo", "@nextlyhq/plugin-seo"],
    ["forms", "@nextlyhq/plugin-form-builder"],
    ["page-builder", "@nextlyhq/plugin-page-builder"],
    ["mcp", "@nextlyhq/plugin-mcp"],
    // Short names are read without regard to case.
    ["SEO", "@nextlyhq/plugin-seo"],
  ])("resolves %s to %s through the catalogue", (name, pkg) => {
    expect(catalogued(name)).toEqual({ package: pkg, version: undefined });
  });

  it.each([
    ["seo@1.2.0", "@nextlyhq/plugin-seo", "1.2.0"],
    ["forms@latest", "@nextlyhq/plugin-form-builder", "latest"],
    ["page-builder@^0.0.2", "@nextlyhq/plugin-page-builder", "^0.0.2"],
    ["mcp@>=1.0.0 <2", "@nextlyhq/plugin-mcp", ">=1.0.0 <2"],
    ["seo@1.2.0-alpha.3", "@nextlyhq/plugin-seo", "1.2.0-alpha.3"],
  ])(
    "resolves %s through the catalogue too, keeping the version",
    (name, pkg, version) => {
      expect(catalogued(name)).toEqual({ package: pkg, version });
    }
  );

  it.each([
    ["sitemap", { name: "sitemap", nearest: [] }],
    // A version does not turn a short name into a package on npm.
    ["form@1.0.0", { name: "form", version: "1.0.0", nearest: ["forms"] }],
    ["seo-tools@latest", { name: "seo-tools", version: "latest", nearest: [] }],
  ] as const)(
    "refuses %s, a short name the catalogue does not hold, rather than looking for it on npm",
    (given, refused) => {
      expect(resolvePluginName(given)).toEqual({
        kind: "unknown-short-name",
        ...refused,
      });
    }
  );

  it.each([
    // A letter added, removed or changed, and two neighbours swapped.
    ["seoo", ["seo"]],
    ["form", ["forms"]],
    ["pagebuilder", ["page-builder"]],
    ["mpc", ["mcp"]],
    // Nothing in the catalogue is near these, so nothing is offered.
    ["sitemap", []],
    ["analytics", []],
  ])(
    "offers the official short names nearest %s, and only near ones",
    (given, nearest) => {
      const resolved = resolvePluginName(given);
      expect(resolved.kind).toBe("unknown-short-name");
      expect(
        resolved.kind === "unknown-short-name" && resolved.nearest
      ).toEqual(nearest);
    }
  );

  it("refuses an unknown short name with the command that searches for plugins", () => {
    const error = pluginShortNameUnknown("sitemap");
    expect(error.code).toBe("PLUGIN_SHORT_NAME_UNKNOWN");
    expect(error.next).toContain("`nextly plugins search sitemap`");
  });

  it("refuses a near miss by naming the official plugin it most likely meant", () => {
    const error = pluginShortNameUnknown("seoo", ["seo"]);
    expect(error.code).toBe("PLUGIN_SHORT_NAME_UNKNOWN");
    expect(error.next).toContain('Did you mean "seo"?');
    expect(error.next).toContain("`nextly plugins add seo`");
    // A suggestion is only offered; nothing is installed under it.
    expect(error.why).toContain("Nothing was changed.");
  });

  it("keeps the version given with a near miss, in the name it suggests", () => {
    expect(resolvePluginName("seoo@1.2.0")).toEqual({
      kind: "unknown-short-name",
      name: "seoo",
      version: "1.2.0",
      nearest: ["seo"],
    });
    const error = pluginShortNameUnknown("seoo", ["seo"], "1.2.0");
    expect(error.next).toContain("`nextly plugins add seo@1.2.0`");
  });

  it("names every official plugin equally near a miss", () => {
    const error = pluginShortNameUnknown("x", ["ai", "mcp"]);
    expect(error.next).toContain('"ai" or "mcp"');
  });
});

describe("reading a name given for a plugin", () => {
  it.each([
    ["seo", { kind: "short-name", name: "seo" }],
    ["Forms", { kind: "short-name", name: "forms" }],
    ["sitemap@2", { kind: "short-name", name: "sitemap", version: "2" }],
    [
      "seo@>=1 <2 || 3.x",
      { kind: "short-name", name: "seo", version: ">=1 <2 || 3.x" },
    ],
    ["seo@latest", { kind: "short-name", name: "seo", version: "latest" }],
    // A near name without the community prefix is still a short name, so a
    // typo never reaches a stranger's package.
    ["form", { kind: "short-name", name: "form" }],
    // The community naming convention.
    [
      "nextly-plugin-sitemap",
      { kind: "package", name: "nextly-plugin-sitemap" },
    ],
    [
      "nextly-plugin-seo@1.0.0",
      { kind: "package", name: "nextly-plugin-seo", version: "1.0.0" },
    ],
    // Scoped, Nextly's own included.
    ["@acme/forms", { kind: "package", name: "@acme/forms" }],
    [
      "@nextlyhq/plugin-seo@1.2.0",
      { kind: "package", name: "@nextlyhq/plugin-seo", version: "1.2.0" },
    ],
    // A scoped name may end like a tarball's file name and is still a
    // package: npm reads the tarball suffix only on an unscoped name.
    ["@acme/other.tgz", { kind: "package", name: "@acme/other.tgz" }],
    [
      "@acme/other.tgz@1.0.0",
      { kind: "package", name: "@acme/other.tgz", version: "1.0.0" },
    ],
  ] as const)("reads %s", (given, read) => {
    expect(readPluginName(given)).toEqual(read);
  });

  it.each([
    "./plugins/seo",
    "../seo",
    // The current and the parent folder, named alone, as npm installs them.
    ".",
    "..",
    "C:\\plugins\\seo",
    "file:../seo",
    "github:acme/nextly-seo",
    "acme/nextly-seo",
    "git+https://github.com/acme/nextly-seo.git",
    "git+ssh://git@github.com/acme/nextly-seo.git",
    "https://example.com/seo.tgz",
    // A tarball in the current folder, as npm installs it, with no path before it.
    "plugin.tgz",
    "plugin.tar.gz",
    "Plugin.TAR",
    // npm reads the part before the `@` as the file, so what follows is no version.
    "plugin.tgz@1",
  ])("reads %s as a location, passed on as given", given => {
    expect(readPluginName(given)).toEqual({
      kind: "location",
      location: given,
    });
  });

  it.each([
    // An alias or an address after `@` is not a version: npm would install
    // another package, or a registry package, under the name. Nothing is
    // passed on, so no word reaches npm by this road.
    "seo@npm:evil",
    "seo@npm:@acme/seo@1.0.0",
    "seo@github:acme/seo",
    "seo@file:../seo",
    "@acme/seo@npm:other",
    // An alias whose target ends like a tarball is still an alias: npm reads
    // the suffix on the name before the `@`, not on what follows it.
    "seo@npm:@acme/other.tgz",
    "seo@npm:other.tgz",
    // Neither a name npm reads as a package of ours to look up, nor a
    // folder, git or web address. npm reads `seo!` as the registry package.
    "seo!",
    "@acme",
    // What follows the `@` is a version, a range or a tag, and nothing beside one.
    "seo@1|x",
    "seo@1 && x",
    "seo@^1 || x!",
    "@acme/seo@next|x",
    // A dot-led word is no folder: a folder named alone is `.` or `..` only.
    ".seo",
    "...",
  ])("refuses %s, which is neither a name to look up nor a location", given => {
    expect(readPluginName(given)).toEqual({ kind: "unreadable", given });
    expect(resolvePluginName(given)).toEqual({ kind: "unreadable", given });
  });

  it("reads a name with nothing after its `@` as the name alone, so `seo@` is the catalogue's seo", () => {
    // npm reads `seo@` as the registry package `seo` at any version; here it
    // is the short name, resolved through the catalogue like `seo`.
    expect(readPluginName("seo@")).toEqual({ kind: "short-name", name: "seo" });
    const resolved = resolvePluginName("seo@");
    expect(resolved.kind === "catalogue" && resolved.entry.package).toBe(
      "@nextlyhq/plugin-seo"
    );
  });

  it("refuses an unreadable name by saying what a plugin may be named by", () => {
    const error = pluginNameUnreadable("seo@npm:evil");
    expect(error.code).toBe("PLUGIN_NAME_UNREADABLE");
    expect(error.what).toContain('"seo@npm:evil"');
    expect(error.why).toContain("Nothing was changed.");
    expect(error.next).toContain("`nextly-plugin-");
  });

  it("gives a versioned package's name alone, so its tier and look-alike read the name", () => {
    const official = readPluginName("@nextlyhq/plugin-seo@1.2.0");
    expect(official.kind === "package" && pluginTierOf(official.name)).toBe(
      "official"
    );
    const lookAlike = readPluginName("nextly-plugin-seo@1.0.0");
    expect(
      lookAlike.kind === "package" && pluginLookAlike(lookAlike.name)
    ).toEqual({ kind: "package", resembles: "@nextlyhq/plugin-seo" });
  });

  it("passes a package through, name and version", () => {
    expect(resolvePluginName("nextly-plugin-seo@1.0.0")).toEqual({
      kind: "package",
      name: "nextly-plugin-seo",
      version: "1.0.0",
    });
  });
});
