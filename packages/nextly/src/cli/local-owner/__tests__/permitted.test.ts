/**
 * Which collections and Singles a person may act on is asked of the gate once per entity, however
 * many parts of it a command handles: a refusal is remembered as an allowance is, so a list with
 * thousands of stranded parts in a collection the person may not read asks once.
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { beforeEach, describe, expect, it, vi } from "vitest";

const asked = vi.hoisted(() => ({ slugs: [] as string[] }));

vi.mock("../../../auth/access/gate-adapters", () => ({
  collectionGateVerdict: async (q: { slug: string }) => {
    asked.slugs.push(q.slug);
    return q.slug === "posts"
      ? { allowed: true }
      : { allowed: false, refusal: "insufficient" };
  },
  singleGateVerdict: async (q: { slug: string }) => {
    asked.slugs.push(q.slug);
    return { allowed: false, refusal: "insufficient" };
  },
}));

// A command's process has no services for a rule's context; none of these entities declares a
// rule, so the work runs as it is.
vi.mock("../../../init/code-rule-context", () => ({
  codeDefinedAccessTargets: () => [],
  withRuleContextOf: (
    _adapter: unknown,
    _config: unknown,
    work: () => unknown
  ) => work(),
}));

const { permittedEntities } = await import("../permitted");

const adapter = {
  getDrizzle: () => ({}),
  getCapabilities: () => ({ dialect: "sqlite" }),
} as unknown as DrizzleAdapter;

const config = { collections: [] };

beforeEach(() => {
  asked.slugs = [];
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
      { kind: "single" as const, slug: "home" },
      { kind: "single" as const, slug: "home" },
    ];
    const permitted = await permittedEntities(
      adapter,
      { userId: "ed" },
      "read",
      parts,
      config
    );
    expect([...permitted]).toEqual(["posts"]);
    expect(asked.slugs.sort()).toEqual(["home", "pages", "posts"]);
  });
});
