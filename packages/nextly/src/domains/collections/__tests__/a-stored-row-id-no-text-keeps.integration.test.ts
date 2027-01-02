/**
 * A row id no text keeps (a control character or half of a character pair), saved before such
 * ids were refused: the system's own, so a duplicate of its entry gives the copy's row a fresh
 * id, and a restore from the trash puts it back as it was, neither refused as a writer's own. A
 * held change holding one, in its field group's rows too, publishes with it, on an entry and on a
 * Single. A version restore holds one a version holds, in a field group's rows too, and its publish
 * puts it live, for an entry and a Single. A duplicate gives such a row a fresh id, a field group's
 * row too. What is not a
 * row is content: a duplicate leaves JSON content, and an id its rows author, as written, and an id
 * in JSON content vouches for no row's.
 */
import { afterAll, beforeAll, expect, it, vi } from "vitest";

import {
  defineCollection,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  json,
  repeater,
  text,
} from "../../../config";
import { container } from "../../../di/container";
import { describeEachDialect } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { isMalformedRowId } from "../../../shared/lib/row-pairing";
import { VersionsRepository } from "../../versions/versions-repository";

const SLUG = "odd_rows";
const HELD = "odd_held";
const PAGE = "odd_page";
/** A Single whose versions are restored, kept apart from the one whose held change is published. */
const PAGE_VERSIONS = "odd_page_versions";
/** A Single whose held change is saved again, kept apart from the others. */
const PAGE_RESAVE = "odd_page_resave";
/** A Single whose refused held save runs inside its caller's transaction. */
const PAGE_TXN = "odd_page_txn";
const ODD = "bell\u0007";
/** Another, for a field group's row, so neither list's id vouches for the other's. */
const BOX_ODD = "box\u0007";

type Row = { id?: unknown; caption?: unknown };
/**
 * How often a save reads a held change, by layout: in place, a save of a document never published;
 * held, one kept beside a live one. None of them is there to judge a row id, so one more is a read
 * of its own.
 *
 * The earlier layout: every save asks whether a change waits (1), and a held save reads the change
 * it builds on (1). Per language, as every installation stores it: a save of an offline document
 * asks whether a change waits, in its language and in the shared part (2); a held save of a live one
 * needs not ask, and reads both parts it builds on (2).
 */
const READS = {
  earlier: { inPlace: 1, held: 2 },
  perLanguage: { inPlace: 2, held: 2 },
};
/**
 * How often a held save over a held change asks for a field group's definition, none of them to
 * judge the ids the held change holds. One asks whether a password lies in the field group, so
 * that the data a save is given stays as it was; the transaction answers it from memory.
 */
const DEFINITION_READS_BEFORE = 8;
type Held = { title?: unknown; lines: Row[]; box: { lines: Row[] } };

/** A document with a held change: its own rows, and a field group's placed on it. */
const heldFields = () => [
  text({ name: "title" }),
  repeater({ name: "lines", fields: [text({ name: "caption" })] }),
  fieldGroup({ name: "box", component: "odd_box" }),
];

/** The field group placed on it. */
const oddBox = () =>
  defineFieldGroup({
    slug: "odd_box",
    fields: [repeater({ name: "lines", fields: [text({ name: "caption" })] })],
  });

/** The type whose entries hold such a change. */
const heldCollection = () =>
  defineCollection({
    slug: HELD,
    status: true,
    versions: { drafts: true },
    fields: heldFields(),
  });

/** A document's content: a title, its own row, and its field group's row. */
const content = (words: string) => ({
  title: words,
  lines: [{ caption: words }],
  box: { lines: [{ caption: words }] },
});

/** How often each of the two saves reads the held change, on the site `site`. */
async function readsOfTheHeldChange(site: TestNextly) {
  const reads = vi.spyOn(VersionsRepository.prototype, "findWorkingDraft");
  try {
    const made = await site.nextly.create({
      collection: HELD,
      data: { ...content("draft") },
    });
    const id = String(made.item.id);
    const save = async (data: Record<string, unknown>) => {
      reads.mockClear();
      await site.nextly.update({
        collection: HELD,
        id,
        data: { ...data, _overwrite: true },
      });
      return reads.mock.calls.length;
    };
    const inPlace = await save(content("in place"));
    await save({ status: "published" });
    const held = await save(content("held"));
    return { inPlace, held };
  } finally {
    reads.mockRestore();
  }
}

describeEachDialect(
  "a row id no text keeps, saved before such ids were refused",
  dialect => {
    let t: TestNextly;

    beforeAll(async () => {
      t = await createTestNextly({
        dialect,
        fieldGroups: [oddBox()],
        collections: [
          defineCollection({
            slug: SLUG,
            fields: [
              text({ name: "title" }),
              repeater({ name: "lines", fields: [text({ name: "caption" })] }),
              json({ name: "payload" }),
              // Rows that author their own `id`.
              repeater({
                name: "codes",
                fields: [text({ name: "id" }), text({ name: "caption" })],
              }),
            ],
          }),
          heldCollection(),
        ],
        singles: [
          defineSingle({
            slug: PAGE,
            status: true,
            versions: { drafts: true },
            fields: heldFields(),
          }),
          defineSingle({
            slug: PAGE_VERSIONS,
            status: true,
            versions: { drafts: true },
            fields: heldFields(),
          }),
          defineSingle({
            slug: PAGE_RESAVE,
            status: true,
            versions: { drafts: true },
            fields: heldFields(),
          }),
          defineSingle({
            slug: PAGE_TXN,
            status: true,
            versions: { drafts: true },
            fields: heldFields(),
          }),
        ],
      });
    }, 120_000);

    afterAll(async () => {
      await t?.destroy();
    });

    /** An entry whose one row is stored under {@link ODD}, as an earlier release could store it. */
    async function entryWithOddRow(): Promise<string> {
      const made = await t.nextly.create({
        collection: SLUG,
        data: { title: "one", lines: [{ caption: "kept" }] },
      });
      const id = String(made.item.id);
      const registry = container.get<{
        getCollectionBySlug(
          slug: string
        ): Promise<{ tableName: string } | null>;
      }>("collectionRegistryService");
      const table = (await registry.getCollectionBySlug(SLUG))?.tableName;
      if (table === undefined) throw new Error(`no table for ${SLUG}`);
      await t.adapter.update(
        table,
        { lines: JSON.stringify([{ id: ODD, caption: "kept" }]) },
        { and: [{ column: "id", op: "=", value: id }] }
      );
      const read = (await t.nextly.findByID({ collection: SLUG, id })) as {
        lines: Row[];
      };
      // The fixture holds: the stored row carries the id no text keeps.
      expect(read.lines.map(row => row.id)).toEqual([ODD]);
      return id;
    }

    it("duplicates its entry, the copy's row given a fresh id", async () => {
      const id = await entryWithOddRow();
      const copy = (await t.nextly.duplicate({ collection: SLUG, id }))
        .item as {
        lines: Row[];
      };
      expect(copy.lines).toHaveLength(1);
      expect(copy.lines[0]?.caption).toBe("kept");
      expect(typeof copy.lines[0]?.id).toBe("string");
      expect(isMalformedRowId(copy.lines[0]?.id as string)).toBe(false);
    });

    it("restores its entry from the trash as it was", async () => {
      const id = await entryWithOddRow();
      await t.nextly.delete({ collection: SLUG, id });
      const restored = (await t.nextly.trash.restore({ id })).item;
      expect(restored).toMatchObject({ restored: true });
      const read = (await t.nextly.findByID({ collection: SLUG, id })) as {
        lines: Row[];
      };
      expect(read.lines).toEqual([{ id: ODD, caption: "kept" }]);
    });

    it("saves its entry again with the row sent back as it was read", async () => {
      const id = await entryWithOddRow();
      const updated = (
        await t.nextly.update({
          collection: SLUG,
          id,
          data: {
            title: "two",
            lines: [{ id: ODD, caption: "edited" }],
            _overwrite: true,
          },
        })
      ).item as { lines: Row[] };
      expect(updated.lines).toEqual([{ id: ODD, caption: "edited" }]);
    });

    it("duplicates its entry with JSON content and an id its rows author as they are", async () => {
      // An `id` in JSON content, or one a row authors, is content: a copy holds it as written.
      // Parsed, so `__proto__` is a key of the value rather than its prototype.
      const payload = JSON.parse(
        '{"__proto__":{"polluted":true},"rows":[{"id":"bell\\u0007","n":1}]}'
      ) as Record<string, unknown>;
      const made = await t.nextly.create({
        collection: SLUG,
        data: { title: "one", payload, codes: [{ id: ODD, caption: "own" }] },
      });
      const copy = (
        await t.nextly.duplicate({ collection: SLUG, id: String(made.item.id) })
      ).item as { payload: Record<string, unknown>; codes: Row[] };
      expect(copy.codes).toEqual([{ id: ODD, caption: "own" }]);
      expect(copy.payload.rows).toEqual([{ id: ODD, n: 1 }]);
      expect(Object.hasOwn(copy.payload, "__proto__")).toBe(true);
      expect(Object.getPrototypeOf(copy.payload)).toBe(Object.prototype);
    });

    it("refuses a row given such an id that only the entry's JSON content holds", async () => {
      // A writer may put any `id` in JSON content: it vouches for no row's id.
      const made = await t.nextly.create({
        collection: SLUG,
        data: { title: "one", payload: { rows: [{ id: ODD }] } },
      });
      await expect(
        t.nextly.update({
          collection: SLUG,
          id: String(made.item.id),
          data: { lines: [{ id: ODD, caption: "new" }], _overwrite: true },
        })
      ).rejects.toMatchObject({
        publicData: {
          errors: expect.arrayContaining([
            expect.objectContaining({ code: "ROW_ID_INVALID" }),
          ]),
        },
      });
    });

    /**
     * The held change of a document whose live rows hold none such: its own row and its field
     * group's row each put under one in the change as stored, as an earlier release could hold
     * them; `read` reads the document, live or held.
     */
    async function heldWithOddRows(
      scope: { kind: "collection" | "single"; slug: string; entryId?: string },
      read: (held: boolean) => Promise<Held>
    ): Promise<void> {
      const [draft] = await t.adapter.select<{ id: string; snapshot: unknown }>(
        "nextly_versions",
        {
          where: {
            and: [
              { column: "scopeKind", op: "=", value: scope.kind },
              { column: "scopeSlug", op: "=", value: scope.slug },
              ...(scope.entryId === undefined
                ? []
                : [
                    {
                      column: "entryId",
                      op: "=" as const,
                      value: scope.entryId,
                    },
                  ]),
              { column: "isAutosave", op: "=", value: false },
              { column: "versionNo", op: "IS NULL" },
            ],
          },
        }
      );
      if (draft === undefined) throw new Error("no held change");
      const snapshot = (
        typeof draft.snapshot === "string"
          ? JSON.parse(draft.snapshot)
          : structuredClone(draft.snapshot)
      ) as Held;
      snapshot.lines[0]!.id = ODD;
      snapshot.box.lines[0]!.id = BOX_ODD;
      await t.adapter.update(
        "nextly_versions",
        { snapshot: JSON.stringify(snapshot) },
        { and: [{ column: "id", op: "=", value: draft.id }] }
      );
      // The fixture holds: the change's rows carry the ids no text keeps, live's do not.
      const held = await read(true);
      expect(held.lines).toEqual([{ id: ODD, caption: "held" }]);
      expect(held.box.lines).toEqual([{ id: BOX_ODD, caption: "held" }]);
      const live = await read(false);
      const liveIds = [...live.lines, ...live.box.lines].map(row => row.id);
      expect(liveIds).not.toContain(ODD);
      expect(liveIds).not.toContain(BOX_ODD);
    }

    it("restores a version whose rows, its field group's too, hold one, as the draft it publishes", async () => {
      const made = await t.nextly.create({
        collection: HELD,
        data: { ...content("one"), status: "published" },
      });
      const id = String(made.item.id);
      await t.nextly.update({
        collection: HELD,
        id,
        data: { ...content("two"), status: "published", _overwrite: true },
      });
      const versions = await t.nextly.versions.list({
        collection: HELD,
        id,
        overrideAccess: true,
      });
      const versionNo = Math.min(
        ...versions.items
          .map(version => Number(version.versionNo))
          .filter(Number.isFinite)
      );
      const where = {
        and: [
          { column: "scopeSlug", op: "=" as const, value: HELD },
          { column: "entryId", op: "=" as const, value: id },
          { column: "versionNo", op: "=" as const, value: versionNo },
        ],
      };
      const [version] = await t.adapter.select<{ snapshot: unknown }>(
        "nextly_versions",
        { where }
      );
      const snapshot = (
        typeof version?.snapshot === "string"
          ? JSON.parse(version.snapshot)
          : structuredClone(version?.snapshot)
      ) as Held;
      // As a version saved before such ids were refused holds them.
      snapshot.lines[0]!.id = ODD;
      snapshot.box.lines[0]!.id = BOX_ODD;
      await t.adapter.update(
        "nextly_versions",
        { snapshot: JSON.stringify(snapshot) },
        where
      );
      const read = async (held: boolean) =>
        (await t.nextly.findByID({
          collection: HELD,
          id,
          ...(held ? { draft: true, status: "all" } : {}),
        })) as unknown as Held;

      // A restore holds the version as a draft, and its publish puts the draft live.
      await t.nextly.versions.restore({
        collection: HELD,
        id,
        versionNo,
        overrideAccess: true,
        _overwrite: true,
      });
      const draft = await read(true);
      expect(draft.lines).toEqual([{ id: ODD, caption: "one" }]);
      expect(draft.box.lines).toEqual([{ id: BOX_ODD, caption: "one" }]);
      await t.nextly.update({
        collection: HELD,
        id,
        data: { status: "published", _overwrite: true },
      });

      const after = await read(false);
      expect(after.title).toBe("one");
      expect(after.lines).toEqual([{ id: ODD, caption: "one" }]);
      expect(after.box.lines).toEqual([{ id: BOX_ODD, caption: "one" }]);
    });

    /**
     * An entry whose held change holds such ids in its own row and its field group's row
     * (`heldWithOddRows`), published: returns its id and a read of it, live or held.
     */
    async function publishedWithOddRows(): Promise<{
      id: string;
      read: (held: boolean) => Promise<Held>;
    }> {
      const made = await t.nextly.create({
        collection: HELD,
        data: { ...content("live"), status: "published" },
      });
      const id = String(made.item.id);
      await t.nextly.update({
        collection: HELD,
        id,
        data: { ...content("held"), _overwrite: true },
      });
      const read = async (held: boolean) =>
        (await t.nextly.findByID({
          collection: HELD,
          id,
          ...(held ? { draft: true, status: "all" } : {}),
        })) as unknown as Held;
      await heldWithOddRows(
        { kind: "collection", slug: HELD, entryId: id },
        read
      );
      await t.nextly.update({
        collection: HELD,
        id,
        data: { status: "published", _overwrite: true },
      });
      return { id, read };
    }

    it("publishes an entry's held change whose rows, its field group's too, hold one, each kept", async () => {
      const { read } = await publishedWithOddRows();

      const after = await read(false);
      expect(after.title).toBe("held");
      expect(after.lines).toEqual([{ id: ODD, caption: "held" }]);
      expect(after.box.lines).toEqual([{ id: BOX_ODD, caption: "held" }]);
    });

    /** The held change's rows sent back as read, each under the id the change holds, edited. */
    const sentBack = (words: string) => ({
      title: words,
      lines: [{ id: ODD, caption: words }],
      box: { lines: [{ id: BOX_ODD, caption: words }] },
    });

    it("saves an entry's held change again whose rows, its field group's too, hold one live dropped", async () => {
      const made = await t.nextly.create({
        collection: HELD,
        data: { ...content("live"), status: "published" },
      });
      const id = String(made.item.id);
      await t.nextly.update({
        collection: HELD,
        id,
        data: { ...content("held"), _overwrite: true },
      });
      const read = async (held: boolean) =>
        (await t.nextly.findByID({
          collection: HELD,
          id,
          ...(held ? { draft: true, status: "all" } : {}),
        })) as unknown as Held;
      await heldWithOddRows(
        { kind: "collection", slug: HELD, entryId: id },
        read
      );

      // Its editor saves it again, sending the rows back as read: the change's own ids.
      await t.nextly.update({
        collection: HELD,
        id,
        data: { ...sentBack("again"), _overwrite: true },
      });

      const held = await read(true);
      expect(held.lines).toEqual([{ id: ODD, caption: "again" }]);
      expect(held.box.lines).toEqual([{ id: BOX_ODD, caption: "again" }]);
      const live = await read(false);
      expect(live.title).toBe("live");
      expect(
        [...live.lines, ...live.box.lines].map(row => row.caption)
      ).toEqual(["live", "live"]);
    });

    it("saves a Single's held change again whose rows, its field group's too, hold one live dropped", async () => {
      const save = (data: Record<string, unknown>) =>
        t.nextly.updateSingle({
          slug: PAGE_RESAVE,
          data: { ...data, _overwrite: true },
        });
      await save({ ...content("live"), status: "published" });
      await save(content("held"));
      const read = async (held: boolean) =>
        (await t.nextly.findSingle({
          slug: PAGE_RESAVE,
          ...(held ? { draft: true, status: "all" } : {}),
        })) as unknown as Held;
      await heldWithOddRows({ kind: "single", slug: PAGE_RESAVE }, read);

      await save(sentBack("again"));

      const held = await read(true);
      expect(held.lines).toEqual([{ id: ODD, caption: "again" }]);
      expect(held.box.lines).toEqual([{ id: BOX_ODD, caption: "again" }]);
      const live = await read(false);
      expect(live.title).toBe("live");
      expect(
        [...live.lines, ...live.box.lines].map(row => row.caption)
      ).toEqual(["live", "live"]);
    });

    it("still refuses such an id a held save introduces, which neither live nor the change holds", async () => {
      const made = await t.nextly.create({
        collection: HELD,
        data: { ...content("live"), status: "published" },
      });
      const id = String(made.item.id);
      await t.nextly.update({
        collection: HELD,
        id,
        data: { ...content("held"), _overwrite: true },
      });
      await expect(
        t.nextly.update({
          collection: HELD,
          id,
          data: {
            lines: [{ id: "new\u0007", caption: "new" }],
            _overwrite: true,
          },
        })
      ).rejects.toMatchObject({
        publicData: {
          errors: expect.arrayContaining([
            expect.objectContaining({ code: "ROW_ID_INVALID" }),
          ]),
        },
      });
    });

    // Counted for a save kept beside a held change, and for one written in place: the row ids are
    // judged from the read the save already makes, never a read of its own.
    it("reads the held change no more often to judge such ids", async () => {
      expect(await readsOfTheHeldChange(t)).toEqual(READS.earlier);
    });

    it("reads no field group's definition more often for a held save over a held change", async () => {
      // The held ids are read, with any schema they need, only where an id no text keeps is met:
      // never for a save that holds none.
      const registry = t.getService("fieldGroupRegistryService" as never) as {
        getComponentBySlug: (...args: unknown[]) => Promise<unknown>;
      };
      const made = await t.nextly.create({
        collection: HELD,
        data: { ...content("live"), status: "published" },
      });
      const id = String(made.item.id);
      await t.nextly.update({
        collection: HELD,
        id,
        data: { ...content("held"), _overwrite: true },
      });
      const reads = vi.spyOn(registry, "getComponentBySlug");
      try {
        await t.nextly.update({
          collection: HELD,
          id,
          data: { ...content("held again"), _overwrite: true },
        });
        expect(reads.mock.calls.length).toBe(DEFINITION_READS_BEFORE);
      } finally {
        reads.mockRestore();
      }
    });

    // A guard: the counter now moves only once the save's row ids are judged; a nested
    // transaction that refuses rolls back to its savepoint today as well.
    it("moves a Single's counter for no held save it refuses, though its caller's transaction goes on", async () => {
      const save = (data: Record<string, unknown>) =>
        t.nextly.updateSingle({
          slug: PAGE_TXN,
          data: { ...data, _overwrite: true },
        });
      await save({ ...content("live"), status: "published" });
      await save(content("held"));
      const meta = (await (
        t.getService("singleRegistryService" as never) as unknown as {
          getSingleBySlug(slug: string): Promise<{ tableName: string } | null>;
        }
      ).getSingleBySlug(PAGE_TXN)) as { tableName: string };
      const revision = async () =>
        Number(
          (
            await t.adapter.select<{ _revision: unknown }>(meta.tableName, {})
          )[0]?._revision
        );
      const before = await revision();

      await t.adapter.transaction(async () => {
        await expect(
          save({ lines: [{ id: "new\u0007", caption: "new" }] })
        ).rejects.toMatchObject({
          publicData: {
            errors: expect.arrayContaining([
              expect.objectContaining({ code: "ROW_ID_INVALID" }),
            ]),
          },
        });
      });

      expect(await revision()).toBe(before);
    });

    it("duplicates an entry whose rows, its field group's too, hold one, each copied row given a fresh id", async () => {
      const { id } = await publishedWithOddRows();

      const copy = (await t.nextly.duplicate({ collection: HELD, id }))
        .item as unknown as Held;

      const rows = [...copy.lines, ...copy.box.lines];
      expect(rows.map(row => row.caption)).toEqual(["held", "held"]);
      for (const row of rows) {
        expect(typeof row.id).toBe("string");
        expect(isMalformedRowId(row.id as string)).toBe(false);
      }
    });

    it("publishes a Single's held change whose rows, its field group's too, hold one, each kept", async () => {
      const save = (data: Record<string, unknown>) =>
        t.nextly.updateSingle({
          slug: PAGE,
          data: { ...data, _overwrite: true },
        });
      await save({ ...content("live"), status: "published" });
      await save(content("held"));
      const read = async (held: boolean) =>
        (await t.nextly.findSingle({
          slug: PAGE,
          ...(held ? { draft: true, status: "all" } : {}),
        })) as unknown as Held;
      await heldWithOddRows({ kind: "single", slug: PAGE }, read);

      await save({ status: "published" });

      const after = await read(false);
      expect(after.title).toBe("held");
      expect(after.lines).toEqual([{ id: ODD, caption: "held" }]);
      expect(after.box.lines).toEqual([{ id: BOX_ODD, caption: "held" }]);
    });

    it("restores a Single's version whose rows, its field group's too, hold one, as the draft it publishes", async () => {
      const save = (data: Record<string, unknown>) =>
        t.nextly.updateSingle({
          slug: PAGE_VERSIONS,
          data: { ...data, _overwrite: true },
        });
      await save({ ...content("one"), status: "published" });
      await save({ ...content("two"), status: "published" });
      const versions = await t.nextly.versions.list({
        single: PAGE_VERSIONS,
        overrideAccess: true,
      });
      const versionNo = Math.min(
        ...versions.items
          .map(version => Number(version.versionNo))
          .filter(Number.isFinite)
      );
      const where = {
        and: [
          { column: "scopeKind", op: "=" as const, value: "single" },
          { column: "scopeSlug", op: "=" as const, value: PAGE_VERSIONS },
          { column: "versionNo", op: "=" as const, value: versionNo },
        ],
      };
      const [version] = await t.adapter.select<{ snapshot: unknown }>(
        "nextly_versions",
        { where }
      );
      const snapshot = (
        typeof version?.snapshot === "string"
          ? JSON.parse(version.snapshot)
          : structuredClone(version?.snapshot)
      ) as Held;
      // As a version saved before such ids were refused holds them.
      snapshot.lines[0]!.id = ODD;
      snapshot.box.lines[0]!.id = BOX_ODD;
      await t.adapter.update(
        "nextly_versions",
        { snapshot: JSON.stringify(snapshot) },
        where
      );
      const read = async (held: boolean) =>
        (await t.nextly.findSingle({
          slug: PAGE_VERSIONS,
          ...(held ? { draft: true, status: "all" } : {}),
        })) as unknown as Held;

      await t.nextly.versions.restore({
        single: PAGE_VERSIONS,
        versionNo,
        overrideAccess: true,
        _overwrite: true,
      });
      const draft = await read(true);
      expect(draft.lines).toEqual([{ id: ODD, caption: "one" }]);
      expect(draft.box.lines).toEqual([{ id: BOX_ODD, caption: "one" }]);
      await save({ status: "published" });

      const after = await read(false);
      expect(after.title).toBe("one");
      expect(after.lines).toEqual([{ id: ODD, caption: "one" }]);
      expect(after.box.lines).toEqual([{ id: BOX_ODD, caption: "one" }]);
    });
  }
);

// A site of its own, on the layout every installation has: the suite above runs on the earlier one.
describeEachDialect(
  "a held change's reads, with every language's values stored apart",
  dialect => {
    let t: TestNextly;

    beforeAll(async () => {
      t = await createTestNextly({
        dialect,
        perLanguageStorage: true,
        fieldGroups: [oddBox()],
        collections: [heldCollection()],
      });
    }, 120_000);

    afterAll(async () => {
      await t?.destroy();
    });

    it("reads the held change no more often to judge such ids", async () => {
      expect(await readsOfTheHeldChange(t)).toEqual(READS.perLanguage);
    });
  }
);
