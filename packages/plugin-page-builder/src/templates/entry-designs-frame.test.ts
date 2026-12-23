/**
 * The entry designs lookup's frame (`meta.frame`): answered only where it is
 * asked for with one entry, only to a caller who may read that entry (the
 * collection and the row alike), and never read for anyone else; and the
 * query that asks for it.
 *
 * That the frame is the PUBLISHED design the site draws the entry with is
 * the integration suite's, against a real instance.
 */
import { describe, expect, it, vi } from "vitest";

import { noPickServices } from "../__tests__/template-pick-services";

import type { EntryFrame } from "./entry-designs-contract";
import {
  parseEntryDesignsQuery,
  readEntryDesignsWithFrame,
  type EntryDesignsAsk,
  type EntryDesignsReads,
} from "./entry-designs-route";
import type { TemplateGuardSetup } from "./template-guard";

const CASES = {
  slug: "cases",
  source: "code",
  labels: { singular: "Case study", plural: "Case studies" },
  fields: [{ name: "slug", type: "text" }],
};

const FRAME: EntryFrame = {
  id: "t1",
  title: "Case study",
  document: { formatVersion: 1, kind: "template", nodes: [] },
};

const guard: TemplateGuardSetup = {
  templatesCollection: "templates",
  ownCollections: () => new Set(["templates", "pages"]),
  readCollection: () => Promise.resolve(CASES),
  holderOf: () => Promise.resolve(null),
  templatesOf: async () => [],
  workingDraftTitleOf: async () => null,
  picks: noPickServices(),
  entryExists: () => Promise.resolve(true),
  holdEntry: () => Promise.resolve(true),
  declaredAddresses: new Map(),
  addressHolderOf: () => Promise.resolve(null),
};

/** Reads for a caller holding `rights`, who may read the entries `readable`. */
function reads(rights: readonly string[], readable: readonly string[]) {
  const frame = vi.fn<NonNullable<EntryDesignsReads["frame"]>>(() =>
    Promise.resolve(FRAME)
  );
  const injected: EntryDesignsReads = {
    can: (action, slug) =>
      Promise.resolve(rights.includes(`${action}-${slug}`)),
    mayPick: () => Promise.resolve(false),
    picks: () => Promise.resolve(new Map()),
    template: () => Promise.resolve(null),
    templates: () => Promise.resolve({ rows: [], hasNext: false }),
    readableEntries: (_collection, ids) =>
      Promise.resolve(new Set(ids.filter(id => readable.includes(id)))),
    typesWithoutAddress: () => Promise.resolve([]),
    entryAddress: () => Promise.resolve(null),
    entryRow: () => Promise.resolve(null),
    addressHolder: () => Promise.resolve(null),
    frame,
  };
  return { injected, frame };
}

const ASKED: EntryDesignsAsk = {
  collection: "cases",
  entry: "c1",
  frame: true,
};

describe("the entry designs lookup's frame", () => {
  it("answers the frame to a caller who may read the entry, even one who may not read templates", async () => {
    for (const rights of [["read-cases", "read-templates"], ["read-cases"]]) {
      const { injected, frame } = reads(rights, ["c1"]);
      const answer = await readEntryDesignsWithFrame(ASKED, guard, injected);
      expect(answer.meta.frame).toEqual(FRAME);
      expect(frame).toHaveBeenCalledWith("cases", "c1", undefined);
    }
  });

  it("answers no frame, and reads none, for a caller who may not read the collection", async () => {
    const { injected, frame } = reads(["read-templates"], ["c1"]);
    const answer = await readEntryDesignsWithFrame(ASKED, guard, injected);
    expect(answer.meta.frame).toBeNull();
    expect(frame).not.toHaveBeenCalled();
  });

  it("answers no frame, and reads none, for a caller whose read rule keeps the entry from them", async () => {
    const { injected, frame } = reads(["read-cases", "read-templates"], ["c2"]);
    const answer = await readEntryDesignsWithFrame(ASKED, guard, injected);
    expect(answer.meta.frame).toBeNull();
    expect(frame).not.toHaveBeenCalled();
  });

  it("says nothing of a frame where none was asked for", async () => {
    const { injected, frame } = reads(["read-cases", "read-templates"], ["c1"]);
    const answer = await readEntryDesignsWithFrame(
      { collection: "cases", entry: "c1" },
      guard,
      injected
    );
    expect("frame" in answer.meta).toBe(false);
    expect(frame).not.toHaveBeenCalled();
  });

  it("reads the frame in the language asked for", async () => {
    const { injected, frame } = reads(["read-cases"], ["c1"]);
    await readEntryDesignsWithFrame(
      { ...ASKED, locale: "fr" },
      guard,
      injected
    );
    expect(frame).toHaveBeenCalledWith("cases", "c1", "fr");
    expect(
      parseEntryDesignsQuery(
        "http://x/?collection=cases&entry=c1&frame=1&locale=fr"
      )
    ).toMatchObject({ frame: "1", locale: "fr" });
    expect(() =>
      parseEntryDesignsQuery("http://x/?collection=cases&entry=c1&locale=fr")
    ).toThrow();
  });

  it("takes frame=1 only beside one entry", () => {
    expect(
      parseEntryDesignsQuery("http://x/?collection=cases&entry=c1&frame=1")
    ).toMatchObject({ collection: "cases", entry: "c1", frame: "1" });
    for (const query of [
      "collection=cases&frame=1",
      "collection=cases&entries=c1,c2&frame=1",
      "template=t1&frame=1",
      "collection=cases&entry=c1&frame=yes",
    ]) {
      expect(() => parseEntryDesignsQuery(`http://x/?${query}`)).toThrow();
    }
  });
});
