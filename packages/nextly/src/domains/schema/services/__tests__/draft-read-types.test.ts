/**
 * What `generate:types` writes for a collection with drafts, and that it
 * writes nothing new for one without.
 *
 * A collection with drafts saves a draft whose required fields are still empty,
 * so a read that can return a draft can hand back `null` where the entry
 * interface promises a value. The generator therefore writes, beside that
 * interface, a draft interface in which every field may be empty, and names it
 * in `Config.collectionDrafts` for the read API to return from draft reads. The
 * compile-time half, the read API's return types over these generated files,
 * lives in `draft-read-types.compile.test.ts`.
 */
import { describe, expect, it } from "vitest";

import type { DynamicSingleRecord } from "../../../../schemas/dynamic-singles/types";
import { TypeGenerator } from "../type-generator";

import { collectionOf, heroFieldGroup } from "./draft-read-fixtures";

const singleWithStatus = {
  slug: "settings",
  label: "Settings",
  fields: [{ name: "siteName", type: "text", required: true }],
  status: true,
} as unknown as DynamicSingleRecord;

describe("generated types of collections without drafts", () => {
  it("are what they were before draft types existed", async () => {
    // A collection with no lifecycle, one that turns it off in so many words,
    // and a Single with drafts: a Single's required fields are still judged on
    // every save, so it has no draft type either.
    const { code } = new TypeGenerator().generateTypesFile(
      [collectionOf("articles"), collectionOf("notes", { status: false })],
      [singleWithStatus],
      [heroFieldGroup]
    );

    await expect(code).toMatchFileSnapshot(
      "__snapshots__/no-drafts.generated-types.txt"
    );
  });
});

describe("generated types of a collection with drafts", () => {
  const generate = () =>
    new TypeGenerator().generateTypesFile(
      [collectionOf("posts", { status: true })],
      [],
      [heroFieldGroup]
    ).code;

  /** The text of one generated interface, from its opening line to its end. */
  const interfaceText = (code: string, name: string): string => {
    const start = code.indexOf(`export interface ${name} {`);
    expect(start).toBeGreaterThanOrEqual(0);
    return code.slice(start, code.indexOf("\n}", start) + 2);
  };

  it("keeps the entry interface a published read returns as it was", () => {
    const entry = interfaceText(generate(), "Posts");
    expect(entry).toContain("  title: string;");
    expect(entry).toContain("  hero: HeroFieldGroup;");
    expect(entry).toContain("    metaTitle: string;");
    expect(entry).toContain('  status: "draft" | "published";');
  });

  it("writes a draft interface in which every field may be empty, at every depth", () => {
    const draft = interfaceText(generate(), "PostsDraft");
    for (const member of [
      "  title?: string | null;",
      "  summary?: string | null;",
      "  rating?: number | null;",
      '  tier?: "gold" | "silver" | null;',
      "  launch?: string | null;",
      "  author?: string | User | null;",
      "  hero?: HeroFieldGroup | null;",
      "  seo?: {",
      "    metaTitle?: string | null;",
      "  links?: Array<{",
      "    url?: string | null;",
      "  subtitle?: string | null;",
      // No read returns a stored password, whatever the write asked for.
      "  secret?: string | null;",
    ]) {
      expect(draft).toContain(member);
    }
    // What a draft still always has: its identity, timestamps and status.
    expect(draft).toContain("  id: string;");
    expect(draft).toContain("  createdAt: string;");
    expect(draft).toContain('  status: "draft" | "published";');
  });

  it("leaves a field group's own interface as it was", () => {
    expect(interfaceText(generate(), "HeroFieldGroup")).toContain(
      "  heading: string;"
    );
  });

  it("names the draft interface in Config for the read API", () => {
    expect(generate()).toContain(
      '  collectionDrafts: {\n    "posts": PostsDraft;\n  };'
    );
  });

  it("refuses a collection whose name is another's draft interface", () => {
    // TypeScript would merge the two declarations rather than refuse them, so
    // each would silently acquire the other's members.
    let refusal: unknown;
    try {
      new TypeGenerator().generateTypesFile([
        collectionOf("posts", { status: true }),
        collectionOf("posts-draft"),
      ]);
    } catch (error) {
      refusal = error;
    }
    const detail = JSON.stringify(refusal);
    expect(detail).toContain("GENERATED_TYPE_NAME_COLLISION");
    expect(detail).toContain("PostsDraft");
    // It says to rename one, so it says what that costs.
    expect(detail).toContain(
      "A renamed entity starts with a new, empty table, and the old one is dropped with its content."
    );
  });
});
