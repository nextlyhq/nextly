/**
 * A plugin's collection with `files`: folded into the configuration exactly
 * as `defineCollection` makes an app's, with the same file fields and the
 * same rules for the option.
 *
 * What separates a correct implementation from the plausible broken ones:
 * - a raw plugin collection gains every file field, once, before its own,
 *   so its entries have somewhere to record a file;
 * - one a plugin declared through `defineCollection`, which already carries
 *   them, does not gain them twice;
 * - the option is judged by the rule an app's is (`filesProblems`): a bad
 *   option, or a field of the plugin's taking a file field's name, stops the
 *   fold, naming the plugin; the same collection with a good option passes;
 * - a collection without `files` is left exactly as it was.
 */
import { describe, expect, it } from "vitest";

import { fileSystemFields } from "../../../collections/config/collection-files";
import { defineCollection, text } from "../../../config";
import type { NextlyServiceConfig } from "../../../di/register";
import { NextlyError } from "../../../errors";
import type { PluginDefinition } from "../../plugin-context";
import { applyPluginSchemaContributions } from "../apply-contributions";

const cfg = (partial: Partial<NextlyServiceConfig>): NextlyServiceConfig =>
  ({ imageProcessor: {}, ...partial }) as unknown as NextlyServiceConfig;

const plugin = (name: string, contributes: unknown): PluginDefinition =>
  ({ name, contributes }) as unknown as PluginDefinition;

const FILES = {
  visibility: "private" as const,
  accept: ["application/pdf"],
  maxSize: 1024,
};

const FILE_FIELDS = fileSystemFields().map(field => field.name);

/** The merged collection `slug`, after the fold. */
function folded(
  contributes: unknown,
  slug: string
): { fields?: Array<{ name?: string }>; admin?: { hidden?: boolean } } {
  const result = applyPluginSchemaContributions(cfg({ collections: [] }), [
    plugin("vault", contributes),
  ]);
  const found = (result.collections ?? []).find(c => c.slug === slug);
  if (found === undefined) throw new Error(`no collection ${slug}`);
  return found as never;
}

/** What the fold threw, or `undefined`. */
function foldError(contributes: unknown): unknown {
  try {
    applyPluginSchemaContributions(cfg({ collections: [] }), [
      plugin("vault", contributes),
    ]);
    return undefined;
  } catch (error) {
    return error;
  }
}

describe("a plugin's collection with files", () => {
  it("gains every file field once, before its own, and is hidden in the admin", () => {
    const collection = folded(
      {
        collections: [
          {
            slug: "vault-docs",
            files: FILES,
            fields: [{ type: "text", name: "note" }],
          },
        ],
      },
      "vault-docs"
    );
    const names = (collection.fields ?? []).map(field => field.name);
    expect(names).toEqual([...FILE_FIELDS, "note"]);
    expect(collection.admin?.hidden).toBe(true);
  });

  it("keeps the fields defineCollection already gave it, without a second copy", () => {
    const declared = defineCollection({
      slug: "vault-docs",
      files: FILES,
      fields: [text({ name: "note" })],
    });
    const collection = folded({ collections: [declared] }, "vault-docs");
    const names = (collection.fields ?? []).map(field => field.name);
    for (const name of FILE_FIELDS) {
      expect(
        names.filter(n => n === name),
        name
      ).toHaveLength(1);
    }
    expect(names).toContain("note");
  });

  it("is refused for an option the app's collection would be refused for, naming the plugin", () => {
    const error = foldError({
      collections: [
        {
          slug: "vault-docs",
          files: { ...FILES, accept: ["text/html"] },
          fields: [],
        },
      ],
    });
    expect(NextlyError.isValidation(error)).toBe(true);
    const detail = JSON.stringify(error);
    expect(detail).toContain("FILES_INVALID");
    expect(detail).toContain("files.accept[0]");
    expect(detail).toContain("vault");
    // Control: the same collection with an accepted type folds.
    expect(
      foldError({
        collections: [{ slug: "vault-docs", files: FILES, fields: [] }],
      })
    ).toBeUndefined();
  });

  it("is refused for a setting a collection of files cannot have", () => {
    const error = foldError({
      collections: [
        { slug: "vault-docs", files: FILES, versions: true, fields: [] },
      ],
    });
    expect(NextlyError.isValidation(error)).toBe(true);
    expect(JSON.stringify(error)).toContain("versions");
  });

  it("is refused when a field of its own takes a file field's name", () => {
    const error = foldError({
      collections: [
        {
          slug: "vault-docs",
          files: FILES,
          fields: [{ type: "number", name: "size" }],
        },
      ],
    });
    expect(NextlyError.isValidation(error)).toBe(true);
    expect(JSON.stringify(error)).toContain("size");
  });

  it("leaves a collection without files exactly as it was", () => {
    const fields = [{ type: "text", name: "note" }];
    const collection = folded(
      { collections: [{ slug: "vault-notes", fields }] },
      "vault-notes"
    );
    expect(collection.fields).toEqual(fields);
    expect(collection.admin).toBeUndefined();
  });
});
