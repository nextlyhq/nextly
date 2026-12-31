/**
 * A plugin's records that name an entry are told to who may read the entry, where the plugin holds
 * their kind to it (`heldToEntry`), as core's own records are; and to whoever reads the log's settings
 * records alone where it doesn't. Records of a kind no running plugin declares, its plugin removed or
 * disabled since, don't say which they were: one that names an entry is held to it.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterAll, beforeAll, expect, it } from "vitest";

import {
  grantTo,
  superAdminUser,
} from "../../../__tests__/fixtures/permission-holders";
import { defineCollection, text } from "../../../config";
import { describeEachDialect } from "../../../plugins/__tests__/helpers/dialect-matrix";
import { definePlugin } from "../../../plugins/plugin-context";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";
import {
  resolveActivityViewer,
  visibleActivityRows,
} from "../activity-log-access";

import { presetHolder, readerOf, session } from "./activity-log-viewers";

const OPEN = "pre_open";
const SHUT = "pre_shut";
const FACTS = ["collection", "entryId", "field"];

const plugin = definePlugin({
  name: "@acme/notes",
  version: "1.0.0",
  nextly: ">=0.0.0",
  contributes: {
    audit: {
      kinds: [
        {
          kind: "acme-notes.held",
          metadataKeys: FACTS,
          heldToEntry: true,
        },
        { kind: "acme-notes.plain", metadataKeys: FACTS },
      ],
    },
  },
});

describeEachDialect("a plugin's record that names an entry", dialect => {
  let t: TestNextly;
  const readers: Record<string, string> = {};
  const entries: Record<string, string> = {};

  beforeAll(async () => {
    t = await createTestNextly({
      dialect,
      seedPublic: true,
      plugins: [plugin],
      collections: [
        defineCollection({ slug: OPEN, fields: [text({ name: "title" })] }),
        // Read by nobody but a super admin, whom no rule holds.
        defineCollection({
          slug: SHUT,
          access: { read: () => false },
          fields: [text({ name: "title" })],
        }),
      ],
    });
    for (const collection of [OPEN, SHUT]) {
      const { item } = await t.nextly.create({
        collection,
        data: { title: "A note" },
        overrideAccess: true,
      });
      entries[collection] = String((item as { id: unknown }).id);
    }
    readers.owner = await superAdminUser(t, "pre-owner");
    readers.admin = await presetHolder(t, "admin");
    // Reads content and the log, and no settings.
    readers.editor = await presetHolder(t, "editor");
    // A preset reaches no collection it isn't opened to.
    await grantTo(t, readers.admin, "read", [OPEN, SHUT]);
    await grantTo(t, readers.editor, "read", ["activity-log", OPEN, SHUT]);
  }, 300_000);
  afterAll(async () => {
    await t?.destroy();
  });

  const row = (id: string, kind: string, collection: string, entry = "") => ({
    source: "audit" as const,
    row: {
      id,
      kind,
      actorUserId: readers.owner,
      metadata: {
        collection,
        entryId: entry === "" ? entries[collection] : entry,
        field: "title",
      } as Record<string, unknown>,
    },
  });
  /** What each record says to `reader`, by its name. */
  const shownTo = async (
    reader: string,
    records = [
      row("held-open", "acme-notes.held", OPEN),
      row("held-shut", "acme-notes.held", SHUT),
      row("held-gone", "acme-notes.held", OPEN, "no-such-entry"),
      row("plain-shut", "acme-notes.plain", SHUT),
    ]
  ) => {
    const id = readers[reader] ?? "";
    const { rows } = await visibleActivityRows(
      records,
      await resolveActivityViewer(session(id), readerOf(id))
    );
    return Object.fromEntries(
      rows.map(({ row: told }) => [String(told.id), told.metadata])
    );
  };

  it("is told to who may read the settings records and the entry", async () => {
    const admin = await shownTo("admin");
    expect(Object.keys(admin).sort()).toEqual(["held-open", "plain-shut"]);
    expect(admin["held-open"]).toMatchObject({ entryId: entries[OPEN] });
    expect(await shownTo("editor")).toEqual({});
  });

  it("is an owner's where the entry is gone, without its id", async () => {
    const owner = await shownTo("owner");
    expect(Object.keys(owner).sort()).toEqual([
      "held-gone",
      "held-open",
      "held-shut",
      "plain-shut",
    ]);
    expect(owner["held-gone"]).toEqual({ collection: OPEN, field: "title" });
    expect(owner["held-shut"]).toMatchObject({ entryId: entries[SHUT] });
  });

  it("is held to the entry where no running plugin declares its kind, and to the settings records alone where it names none", async () => {
    const kind = "acme-removed.done";
    const plain = row("none", kind, SHUT);
    const records = [
      row("open", kind, OPEN),
      row("shut", kind, SHUT),
      row("gone", kind, OPEN, "no-such-entry"),
      { ...plain, row: { ...plain.row, metadata: { count: 1 } } },
    ];
    expect(Object.keys(await shownTo("admin", records)).sort()).toEqual([
      "none",
      "open",
    ]);
    expect(await shownTo("editor", records)).toEqual({});
    const owner = await shownTo("owner", records);
    expect(Object.keys(owner).sort()).toEqual(["gone", "none", "open", "shut"]);
    expect(owner["gone"]).toEqual({ collection: OPEN, field: "title" });
  });
});
