import { describe, it } from "vitest";

import { chainedOverviewRow as chained } from "@admin/test-utils/classic-zod/boundary-schemas";
import { expectSameOutcomes } from "@admin/test-utils/same-outcome";

import { rowSchema } from "../overview-rows";

/**
 * The overview's row schema reads every row as the chained-API schema it
 * replaced did: the `.catch(undefined)` that drops an unreadable count or
 * text, the whole, non-negative counts, a `null` draft count, and the kind and
 * slug a row cannot be read without.
 */
describe("overview row schema on zod/mini", () => {
  it("reads every row as the chained schema did", () => {
    expectSameOutcomes(chained, rowSchema, [
      { kind: "collection", slug: "posts", count: 3, draft: 1 },
      { kind: "collection", slug: "posts", count: 3, draft: null },
      { kind: "single", slug: "home", updatedAt: "2026-12-01T00:00:00Z" },
      {
        kind: "single",
        slug: "home",
        updatedAt: "2026-12-01T00:00:00Z",
        userId: "u1",
        userName: "Ada",
        actorType: "user",
        identityErasedAt: "",
      },
      // Caught: a fraction, a negative, a string count, an empty text.
      { kind: "collection", slug: "posts", count: 1.5, draft: -1 },
      { kind: "collection", slug: "posts", count: "3", draft: "x" },
      { kind: "single", slug: "home", userName: "", updatedAt: 5 },
      // Kept out of the answer: no kind, a kind it does not know, no slug.
      { slug: "posts", count: 3 },
      { kind: "page", slug: "posts" },
      { kind: "collection", slug: "" },
      { kind: "collection" },
      null,
      "posts",
      // An unknown key is stripped.
      { kind: "collection", slug: "posts", count: 0, extra: true },
    ]);
  });
});
