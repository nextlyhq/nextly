/**
 * What the operations a coding tool builds pages with declare: for coding tools alone, with nothing
 * that publishes, deletes or changes custom CSS, and none of what they do loaded with the plugin.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";
import { z } from "zod";

import { pageBuilder } from "../plugin";

import { UPDATE_PAGE_INPUT } from "./change-shapes";
import { PAGE_OPERATIONS } from "./names";

const operations = pageBuilder().contributes?.operations ?? [];

describe("the operations a coding tool builds pages with", () => {
  it("are the six, by the names they are published under", () => {
    expect(operations.map(({ toolName }) => toolName).toSorted()).toEqual([
      "get_block_schema",
      "get_page",
      "get_site_context",
      "list_blocks",
      "update_page",
      "validate_page",
    ]);
    expect(operations.map(({ id }) => id).toSorted()).toEqual(
      Object.values(PAGE_OPERATIONS)
        .map(({ id }) => id)
        .toSorted()
    );
  });

  it("are for coding tools alone, on no door apps from outside come by", () => {
    for (const { id, doors, codingTools, chatExposed } of operations) {
      expect(doors, id).toEqual(["local", "site"]);
      expect([codingTools, chatExposed], id).toEqual([true, undefined]);
    }
  });

  it("look, but for the one that saves drafts only", () => {
    const writing = operations.filter(({ level }) => level !== "read");
    expect(writing.map(({ toolName }) => toolName)).toEqual(["update_page"]);
    expect(writing[0]).toMatchObject({
      level: "draft",
      savesDraftsOnly: true,
      dryRun: true,
      permission: { kind: "permission", name: "update-pages" },
    });
    for (const { permission, level, toolName } of operations) {
      const reads = level === "read" && toolName !== "validate_page";
      if (reads) expect(permission).toMatchObject({ name: "read-pages" });
    }
  });

  it("ask for no language: every language shows the same blocks", () => {
    for (const { id, input, output } of operations) {
      for (const shape of [input, output]) {
        const told = JSON.stringify(z.toJSONSchema(shape as z.ZodType));
        expect(told, id).not.toMatch(/"(locale|perLanguage)"/);
      }
    }
    const given = { id: "p", rev: "1", changes: [{ kind: "remove", id: "a" }] };
    expect(UPDATE_PAGE_INPUT.safeParse(given).success).toBe(true);
    expect(
      UPDATE_PAGE_INPUT.safeParse({ ...given, locale: "de" }).success
    ).toBe(false);
  });

  it("take nothing that publishes, deletes a page or writes CSS", () => {
    const taken = JSON.stringify(z.toJSONSchema(UPDATE_PAGE_INPUT));
    expect(taken).toContain("removeBlocks");
    for (const word of ["customCss", "status", "publish"]) {
      expect(taken, word).not.toContain(`"${word}"`);
    }
  });

  it("load none of what they do, nor anything of an agent's server, with the plugin", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const imports = (file: string) =>
      [
        ...readFileSync(join(here, file), "utf8").matchAll(
          /^import\s(?!type\b)[^;]*?from\s*"([^"]+)";/gms
        ),
      ].map(([, specifier]) => specifier ?? "");
    const files = ["operations.ts", "change-shapes.ts", "reading-shapes.ts"];
    expect(new Set(files.flatMap(imports))).toEqual(
      new Set([
        "@nextlyhq/plugin-sdk",
        "nextly/zod",
        "../collections/pages",
        "./change-shapes",
        "./names",
        "./reading-shapes",
      ])
    );
    expect(imports("names.ts")).toEqual([]);
    // The control: the reader finds what a module that does the work imports.
    expect(imports("update-page.ts")).toContain("./judge");
  });
});
