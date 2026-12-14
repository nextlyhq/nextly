/**
 * The labelling the site archive writer and the plugins' test kit share, on
 * what an archive writes of a plugin's collection: a version of its history,
 * and an entry's document.
 *
 * - What the reader may read is judged on a version's snapshot as stored,
 *   before the labels take anything out of it: a field rule may read a
 *   sibling the labels would remove.
 * - An entry's own values (a version's `label`, a document's `status`) go
 *   whole with it, judged by the entity's label alone, even where the plugin
 *   labels a field of the same name to stay home.
 */
import { text } from "node:stream/consumers";

import { beforeAll, describe, expect, it } from "vitest";

import { loadDialectTables } from "../../../../database/dialect-tables";
import type { EntityLabels } from "../../secrets/core-labels";
import { createOutgoingFilter } from "../../secrets/outgoing-filter";
import { versionsPartPath } from "../format";
import { PartWriter } from "../part-writer";
import { labelledDocument } from "../site/document-labels";
import type { ArchiveDocument, SnapshotRedaction } from "../site/documents";
import { writeVersionParts } from "../site/history-and-plugins";
import { createTempDirSpool } from "../spool";

import { stubDb, T0, T1 } from "./helpers/stub-site";

beforeAll(async () => {
  await loadDialectTables("postgresql");
});

/**
 * A plugin's collection, content but for two fields it keeps home: one named
 * like a version's own `label`, and a flag a field rule reads.
 */
const NOTES: EntityLabels = {
  why: "labelled by a plugin for this test",
  declared: ["body", "private", "label", "status"],
  label: "content",
  fields: { private: "runtime", label: "runtime", status: "personal" },
};

function filterOf() {
  return createOutgoingFilter({
    dialect: "postgresql",
    profile: { kind: "export", includePersonal: false },
    entities: { collections: { notes: NOTES } },
  });
}

/** A durable version of a note, as the versions table holds it. */
function versionRow(snapshot: Record<string, unknown>) {
  return {
    id: "v1",
    scopeKind: "collection",
    scopeSlug: "notes",
    entryId: "n1",
    versionNo: 1,
    status: "published",
    isAutosave: false,
    snapshot,
    label: null,
    locale: null,
    sourceVersionNo: null,
    draftKey: null,
    createdBy: "u1",
    createdAt: new Date(T0),
    updatedAt: new Date(T1),
    revision: 0,
    baseVersionNo: null,
    baseDraftRevision: null,
    fieldSources: null,
    changedLocales: null,
    sharedChanged: null,
  };
}

describe("a version of a labelled plugin collection's history", () => {
  it("is judged for the reader as stored, then labelled, and keeps its own label", async () => {
    const stored = { body: "Hello", private: true, label: "Draft name" };
    const seen: unknown[] = [];
    // A reader's judging, as `snapshotRedaction` hands a snapshot to it.
    const redact: SnapshotRedaction = version => {
      seen.push(structuredClone(version.snapshot));
      return Promise.resolve(true);
    };
    const spool = await createTempDirSpool();
    try {
      const writer = new PartWriter(spool);
      await writeVersionParts({
        db: stubDb({ nextly_versions: [versionRow({ ...stored })] }),
        dialect: "postgresql",
        filter: filterOf(),
        writer,
        scopeKind: "collection",
        slug: "notes",
        redact,
      });
      const [line] = (
        await text(spool.read(versionsPartPath("collection", "notes", 1)))
      )
        .trim()
        .split("\n")
        .map(each => JSON.parse(each) as Record<string, unknown>);

      // The reader's rules saw every field the version holds.
      expect(seen).toEqual([stored]);
      // The labels then kept the runtime fields home, the field named
      // `label` among them, and left the version's own `label` in place.
      expect(line).toMatchObject({
        entryId: "n1",
        versionNo: 1,
        label: null,
        snapshot: { body: "Hello" },
      });
    } finally {
      await spool.dispose();
    }
  });
});

describe("an entry's document", () => {
  it("keeps its own status whole, whatever a field named status is labelled", () => {
    const document: ArchiveDocument = {
      id: "n1",
      status: null,
      createdAt: T0,
      updatedAt: T1,
      firstPublishedAt: null,
      values: { body: "Hello", status: "a value of the field" },
      languages: {},
      createdBy: null,
      workingDrafts: [],
    };

    expect(
      labelledDocument(
        filterOf(),
        { kind: "collection", slug: "notes" },
        document
      )
    ).toEqual({
      id: "n1",
      status: null,
      createdAt: T0,
      updatedAt: T1,
      firstPublishedAt: null,
      createdBy: null,
      // The field named `status` is personal: it stays home from an export
      // without people, and the document's own status goes.
      values: { body: "Hello" },
      languages: {},
      workingDrafts: [],
    });
  });
});
