import { describe, it } from "vitest";

import { chainedBlockListing as chained } from "@admin/test-utils/classic-zod/boundary-schemas";
import { expectSameOutcomes } from "@admin/test-utils/same-outcome";

import { LISTING } from "../useBlockCatalogs";

/** The Page Builder's block listing reads as the chained-API schema read it. */
describe("block listing schema on zod/mini", () => {
  it("reads every listing as the chained schema did", () => {
    const block = {
      name: "hero",
      label: "Hero",
      description: "A large banner",
      source: "core",
      matchedBy: ["hero"],
      props: [{ name: "title", label: "Title", type: "text" }],
    };
    expectSameOutcomes(chained, LISTING, [
      { items: [] },
      { items: [block] },
      { items: [{ ...block, source: null }] },
      { items: [{ ...block, extra: 1 }], total: 1 },
      { items: [{ ...block, source: undefined }] },
      { items: [{ ...block, matchedBy: "hero" }] },
      { items: [{ ...block, props: [{ name: "title" }] }] },
      { items: [{ name: "hero" }] },
      { items: null },
      {},
      [],
    ]);
  });
});
