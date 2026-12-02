/**
 * A read-ahead step's answer, read by another copy of this module.
 *
 * The route makes a list's read-ahead steps (`judgedStep`), and the
 * Collection list block schedules them. A host's bundler can load this
 * package more than once in one render, and the block can then run in a copy
 * of the module other than the route's. Each copy has its own module state,
 * so a step's answer must travel with the step's promise. Two fresh copies of
 * the module stand in for that here.
 */
import type { BlockNode } from "@nextlyhq/blocks-engine";
import { describe, expect, it, vi } from "vitest";

import { createStandaloneContext, type ListBatchReads } from "../context";

type ListBatchModule = typeof import("./list-batch");

/** A fresh copy of the module, with module state of its own. */
async function freshCopy(): Promise<ListBatchModule> {
  vi.resetModules();
  return import("./list-batch");
}

/** An image linking to a page: a run of links, then a run of images. */
const picture: BlockNode = {
  id: "pic",
  type: "core/image",
  version: 1,
  props: { mediaId: "m1", entryCollection: "pages", entryId: "about" },
};

/** Whether the images were read ahead after the links' step primed less. */
async function readsImagesAfterRefusal(
  maker: ListBatchModule,
  scheduler: ListBatchModule
): Promise<boolean> {
  const reads: ListBatchReads = {
    related: vi.fn(async () => new Map()),
    // Primed less than it was asked: nothing more is read ahead.
    entryPaths: maker.judgedStep(async () => false),
    media: vi.fn(async () => undefined),
  };
  await scheduler.readListAhead(
    [{ id: "p1" }],
    [picture],
    createStandaloneContext({ listReads: reads }),
    {
      nodeId: "list",
      collection: "posts",
      contextOf: item => createStandaloneContext({ listReads: reads, item }),
    }
  );
  return vi.mocked(reads.media!).mock.calls.length > 0;
}

describe("a read-ahead step made by one copy of the module and scheduled by another", () => {
  it("stops the reads ahead where the step primed less, as in one copy", async () => {
    const one = await freshCopy();
    // CONTROL: one copy makes and schedules the step.
    expect(await readsImagesAfterRefusal(one, one)).toBe(false);
    const other = await freshCopy();
    expect(other).not.toBe(one);
    expect(await readsImagesAfterRefusal(one, other)).toBe(false);
  });
});
