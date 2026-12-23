/**
 * Reading a package.json's `nextly` key: nothing declared, today's
 * registration block, a declaration, and a format newer than this Nextly.
 */
import { describe, expect, it } from "vitest";

import { readPluginPackageDeclaration } from "./read";

describe("reading a package's nextly key", () => {
  it.each([
    ["no package.json value", undefined],
    ["no nextly key", { name: "@acme/seo" }],
    ["a nextly key that is not an object", { nextly: "yes" }],
    ["a nextly key with neither format nor plugin", { nextly: { other: 1 } }],
  ])("finds nothing declared with %s", (_, manifest) => {
    expect(readPluginPackageDeclaration(manifest)).toEqual({ kind: "none" });
  });

  it("reads a package with only today's registration block as it always was", () => {
    expect(
      readPluginPackageDeclaration({
        nextly: { plugin: { export: "default" } },
      })
    ).toEqual({ kind: "registration", registration: { export: "default" } });
  });

  it("refuses a malformed registration block, naming the field", () => {
    expect(
      readPluginPackageDeclaration({ nextly: { plugin: { export: "a-b" } } })
    ).toEqual({
      kind: "invalid",
      of: "registration",
      problems: [
        "nextly.plugin.export: `export` must be a JavaScript name, or `default`",
      ],
    });
  });

  /**
   * An optional key added after this Nextly keeps the format number, so the
   * site's reader reads the rest and ignores it, at the top and inside a
   * block. The author's check refuses it, so a misspelt key fails where the
   * author sees it. A plain format 1 declaration is the control.
   */
  it("reads past an optional key it does not know, where the author's reading refuses it", () => {
    const manifest = {
      nextly: {
        format: 1,
        core: "^1.0.0",
        databases: ["sqlite"],
        laterKey: { anything: true },
        access: { outbound: ["api.example.com"], laterNested: "x" },
      },
    };
    expect(readPluginPackageDeclaration(manifest)).toEqual({
      kind: "declared",
      declaration: {
        format: 1,
        core: "^1.0.0",
        databases: ["sqlite"],
        access: { outbound: ["api.example.com"] },
      },
    });
    const strict = readPluginPackageDeclaration(manifest, {
      unknownKeys: "refuse",
    });
    expect(strict.kind).toBe("invalid");
    expect(strict.kind === "invalid" && strict.problems.join("\n")).toMatch(
      /laterKey[\s\S]*laterNested|laterNested[\s\S]*laterKey/
    );
  });

  it("still refuses a known key with a wrong value, though it reads past unknown ones", () => {
    const reading = readPluginPackageDeclaration({
      nextly: {
        format: 1,
        core: "^1.0.0",
        databases: [],
        laterKey: 1,
      },
    });
    expect(reading).toEqual({
      kind: "invalid",
      of: "declaration",
      problems: ["nextly.databases: must name at least one database"],
    });
  });

  it("reads a declaration in a newer format only for its Nextly versions", () => {
    // Fields that mean something else in format 3 are not read as format 1's,
    // so a malformed one does not turn the answer into "invalid".
    expect(
      readPluginPackageDeclaration({
        nextly: { format: 3, core: " ^1.0.0 ", databases: "every" },
      })
    ).toEqual({ kind: "newer-format", format: 3, core: "^1.0.0" });
    expect(readPluginPackageDeclaration({ nextly: { format: 99 } })).toEqual({
      kind: "newer-format",
      format: 99,
    });
  });
});
