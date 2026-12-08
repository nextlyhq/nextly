/**
 * Which collections and Singles a person may act on, asked of the gate:
 * - once per entity, however many parts of it a command handles: a refusal is remembered as an
 *   allowance is, so a list with thousands of stranded parts in a collection the person may not
 *   read asks once;
 * - answered per entity, kind and slug both: a Single allowed never opens the collection of the
 *   same slug, which the gate refused;
 * - with the rules the gate would read at a start, where a collection and a Single of one slug
 *   both declare rules: the collection's.
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AccessTarget } from "../../../auth/access/decide";
import { defineCollection, defineSingle, text } from "../../../config";

const asked = vi.hoisted(() => ({
  slugs: [] as string[],
  ruleKinds: [] as Array<string | undefined>,
}));

type Question = {
  slug: string;
  rules?: { getRegisteredTarget(slug: string): AccessTarget | undefined };
};

vi.mock("../../../auth/access/gate-adapters", () => ({
  collectionGateVerdict: async (q: Question) => {
    asked.slugs.push(`collection:${q.slug}`);
    asked.ruleKinds.push(q.rules?.getRegisteredTarget(q.slug)?.kind);
    return q.slug === "posts"
      ? { allowed: true }
      : { allowed: false, refusal: "insufficient" };
  },
  singleGateVerdict: async (q: Question) => {
    asked.slugs.push(`single:${q.slug}`);
    return q.slug === "home"
      ? { allowed: true }
      : { allowed: false, refusal: "insufficient" };
  },
}));

// A command's process has no services for a rule's context: the work runs as it is.
vi.mock("../../../init/code-rule-context", async importOriginal => ({
  ...(await importOriginal<typeof import("../../../init/code-rule-context")>()),
  withRuleContextOf: (
    _adapter: unknown,
    _config: unknown,
    work: () => unknown
  ) => work(),
}));

const { entityKey, permittedEntities } = await import("../permitted");

const adapter = {
  getDrizzle: () => ({}),
  getCapabilities: () => ({ dialect: "sqlite" }),
} as unknown as DrizzleAdapter;

beforeEach(() => {
  asked.slugs = [];
  asked.ruleKinds = [];
});

describe("permittedEntities", () => {
  it("asks once per entity, refused or allowed", async () => {
    const parts = [
      ...Array.from({ length: 50 }, () => ({
        kind: "collection" as const,
        slug: "pages",
      })),
      ...Array.from({ length: 50 }, () => ({
        kind: "collection" as const,
        slug: "posts",
      })),
      { kind: "single" as const, slug: "about" },
      { kind: "single" as const, slug: "about" },
    ];
    const permitted = await permittedEntities(
      adapter,
      { userId: "ed" },
      "read",
      parts,
      { collections: [] }
    );
    expect([...permitted]).toEqual([
      entityKey({ kind: "collection", slug: "posts" }),
    ]);
    expect(asked.slugs.sort()).toEqual([
      "collection:pages",
      "collection:posts",
      "single:about",
    ]);
  });

  it("answers a collection and a Single of one slug apart", async () => {
    const permitted = await permittedEntities(
      adapter,
      { userId: "ed" },
      "read",
      [
        { kind: "collection", slug: "home" },
        { kind: "single", slug: "home" },
      ],
      { collections: [] }
    );
    expect(permitted.has(entityKey({ kind: "single", slug: "home" }))).toBe(
      true
    );
    expect(permitted.has(entityKey({ kind: "collection", slug: "home" }))).toBe(
      false
    );
  });

  it("hands the gate the collection's rules where a Single of the same slug declares some too", async () => {
    await permittedEntities(
      adapter,
      { userId: "ed" },
      "read",
      [{ kind: "collection", slug: "home" }],
      {
        collections: [
          defineCollection({
            slug: "home",
            access: { read: () => false },
            fields: [text({ name: "title" })],
          }),
        ],
        singles: [
          defineSingle({
            slug: "home",
            access: { read: () => true },
            fields: [text({ name: "headline" })],
          }),
        ],
      }
    );
    expect(asked.ruleKinds).toEqual(["collection"]);
  });
});
