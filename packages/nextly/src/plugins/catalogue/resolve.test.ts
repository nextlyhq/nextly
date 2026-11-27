/**
 * A name given for a plugin: a short name resolves only through the
 * catalogue, an unknown one is refused, and anything else is a package.
 */
import { describe, expect, it } from "vitest";

import { pluginShortNameUnknown } from "../../cli/errors/areas/plugins";

import { pluginNameKind, resolvePluginName } from "./resolve";

describe("resolving a short name", () => {
  it.each([
    ["seo", "@nextlyhq/plugin-seo"],
    ["forms", "@nextlyhq/plugin-form-builder"],
    ["page-builder", "@nextlyhq/plugin-page-builder"],
    ["mcp", "@nextlyhq/plugin-mcp"],
    // Short names are read without regard to case.
    ["SEO", "@nextlyhq/plugin-seo"],
  ])("resolves %s to %s through the catalogue", (name, pkg) => {
    const resolved = resolvePluginName(name);
    expect(resolved.kind).toBe("catalogue");
    expect(resolved.kind === "catalogue" && resolved.entry.package).toBe(pkg);
  });

  it("refuses a short name the catalogue does not hold, rather than looking for it on npm", () => {
    expect(resolvePluginName("sitemap")).toEqual({
      kind: "unknown-short-name",
      name: "sitemap",
    });
  });

  it("refuses an unknown short name with the command that searches for plugins", () => {
    const error = pluginShortNameUnknown("sitemap");
    expect(error.code).toBe("PLUGIN_SHORT_NAME_UNKNOWN");
    expect(error.next).toContain("`nextly plugins search sitemap`");
  });
});

describe("telling a short name from a package", () => {
  it.each([
    "seo",
    "page-builder",
    "sitemap",
    "Forms",
    // A near name without the community prefix is still read as a short name,
    // so a typo never reaches a stranger's package.
    "form",
  ])("reads %s as a short name", name => {
    expect(pluginNameKind(name)).toBe("short-name");
  });

  it.each([
    // The community naming convention.
    "nextly-plugin-sitemap",
    "nextly-plugin-seo",
    // Scoped, Nextly's own included.
    "@nextlyhq/plugin-seo",
    "@acme/forms",
    // A version or a tag.
    "cool-seo@1.2.0",
    "cool-seo@latest",
    // Folders and addresses.
    "./plugins/seo",
    "../seo",
    "C:\\plugins\\seo",
    "file:../seo",
    "github:acme/nextly-seo",
    "git+https://github.com/acme/nextly-seo.git",
    "https://example.com/seo.tgz",
  ])("reads %s as a package", name => {
    expect(pluginNameKind(name)).toBe("package");
  });

  it("passes a package through untouched", () => {
    expect(resolvePluginName("nextly-plugin-seo")).toEqual({
      kind: "package",
      name: "nextly-plugin-seo",
    });
  });
});
