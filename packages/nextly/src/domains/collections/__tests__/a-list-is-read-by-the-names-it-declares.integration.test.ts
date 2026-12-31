/**
 * What a list, a group or a field group already holds under a column's name (`row_note` for
 * `rowNote`), as trusted code may have stored it: a read answers that key and the field's own name
 * beside it, empty. Such a document is sent back, duplicated, published from a held change by its
 * editor, by trusted code and by a release that falls due, and restored from a version, and each
 * of them goes through. The field's own name always stands: no step brings the other value back
 * over it, however many saves follow. What a writer sends back as they read it changes nothing,
 * of a field they may not set among them, and is still stored after the save.
 *
 * Every value a save must keep is compared, so one that dropped a declared value to get through
 * fails as one that refused does.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterAll, beforeAll, expect, it } from "vitest";

import {
  grantTo,
  userWhoMay,
} from "../../../__tests__/fixtures/permission-holders";
import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import {
  defineCollection,
  defineFieldGroup,
  fieldGroup,
  group,
  repeater,
  text,
} from "../../../config";
import { describeEachDialect } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { seedLiveAuthor } from "../../releases/__tests__/helpers/live-author";
import {
  ANY_EDITABLE_STATE,
  lockServerOf,
  scheduleAsItStands,
} from "../../releases/__tests__/helpers/release-writes";
import { applyDueReleases } from "../../releases/apply-due-releases";
import { createReleaseMutations } from "../../releases/release-mutations";
import { ReleasesRepository } from "../../releases/releases-repository";

perLanguageStorageSuite();

const PAGES = "lrn_pages";
const WORDS = "lrn_words";
const CARD = "lrn_card";
const EDITOR = "lrn-editor";

type Doc = Record<string, unknown>;
/** Whether a place holds the column's name alone, or the field's own beside it. */
type How = "alone" | "beside";

/** A field nobody but trusted code may set. */
const kept = { access: { create: () => false, update: () => false } };

const rowFields = () => [
  text({ name: "rowNote" }),
  text({ name: "rowWord" }),
  text({ name: "rowKept", ...kept }),
];

const fields = (localized: boolean) => [
  text({ name: "title", ...(localized ? { localized: true } : {}) }),
  repeater({ name: "lineRows", fields: rowFields() }),
  group({ name: "box", fields: rowFields() }),
  fieldGroup({ name: "card", component: CARD }),
];

describeEachDialect("a list is read by the names it declares", dialect => {
  let t: TestNextly;

  beforeAll(async () => {
    t = await createTestNextly({
      dialect,
      seedPublic: true,
      localization: { locales: ["en", "de"], defaultLocale: "en" },
      fieldGroups: [
        defineFieldGroup({
          slug: CARD,
          fields: [
            text({ name: "cardNote" }),
            repeater({ name: "lines", fields: rowFields() }),
          ],
        }),
      ],
      collections: [
        defineCollection({
          slug: PAGES,
          status: true,
          versions: { drafts: true },
          fields: fields(false),
        }),
        defineCollection({
          slug: WORDS,
          localized: true,
          status: true,
          versions: { drafts: true },
          fields: fields(true),
        }),
      ],
    });
    expect(t.adapter.dialect).toBe(dialect);
    await userWhoMay(t, EDITOR, "create", [PAGES, WORDS]);
    for (const action of ["read", "update", "publish"]) {
      await grantTo(t, EDITOR, action, [PAGES, WORDS]);
    }
  }, 300_000);
  afterAll(async () => {
    await t?.destroy();
  });

  const person = { overrideAccess: false, user: { id: EDITOR } };
  const trusted = { overrideAccess: true };
  type As = typeof person | typeof trusted;

  const row = (note: string) => ({ rowNote: note, rowWord: "w" });
  const body = (note = "own") => ({
    title: "First",
    lineRows: [row(note)],
    box: row(note),
    card: { cardNote: "c", lines: [row(note)] },
  });
  const make = async (slug: string, data: Doc): Promise<string> =>
    String(
      (
        (await t.nextly.create({ collection: slug, data, ...trusted })) as {
          item: Doc;
        }
      ).item.id
    );
  const read = async (
    slug: string,
    id: string,
    as: As = person
  ): Promise<Doc> =>
    (await t.nextly.findByID({
      collection: slug,
      id,
      status: "all",
      depth: 0,
      ...as,
    } as never)) as unknown as Doc;
  const save = (slug: string, id: string, data: Doc, as: As = person) =>
    t.nextly.update({
      collection: slug,
      id,
      data: { ...data, _overwrite: true },
      ...as,
    } as never);
  /** The value each of the three places holds under a name. */
  const inside = (doc: Doc, name: string): unknown[] =>
    [
      (doc.lineRows as Doc[])[0],
      doc.box as Doc,
      ((doc.card as Doc).lines as Doc[])[0],
    ].map(held => held?.[name] ?? null);

  const tablesOf = (slug: string) => [
    `dc_${slug}`,
    `dc_${slug}_locales`,
    `fg_${CARD}`,
    `fg_${CARD}_locales`,
  ];
  /** Every object inside `value` changed by `change`, the value itself among them. */
  const changedInside = (value: unknown, change: (held: Doc) => void): void => {
    if (typeof value !== "object" || value === null) return;
    if (!Array.isArray(value)) change(value as Doc);
    for (const held of Object.values(value)) changedInside(held, change);
  };
  /** The JSON of a stored row's column, or undefined where it holds none. */
  const jsonOf = (value: unknown): object | undefined => {
    if (typeof value === "object" && value !== null) {
      return value instanceof Date ? undefined : value;
    }
    if (typeof value !== "string" || !/^[[{]/.test(value)) return undefined;
    return JSON.parse(value) as object;
  };
  /** One stored row of the entry: its table, and whether every language shares it. */
  interface StoredRow {
    table: string;
    shared: boolean;
    stored: Doc;
  }
  /** The entry's row, its languages' rows and its field groups' rows. */
  const rowsOfEntry = async (
    slug: string,
    id: string
  ): Promise<StoredRow[]> => {
    const cards = await t.adapter.select<Doc>(`fg_${CARD}`, {});
    const own = cards.filter(card => card._parent_id === id);
    const owners = new Set([id, ...own.map(card => String(card.id))]);
    const rows: StoredRow[] = [];
    for (const table of tablesOf(slug)) {
      if (!(await t.adapter.tableExists(table))) continue;
      const shared = !table.endsWith("_locales");
      for (const stored of await t.adapter.select<Doc>(table, {})) {
        const owner = String(shared ? stored.id : stored._parent);
        if (owners.has(owner)) rows.push({ table, shared, stored });
      }
    }
    return rows;
  };
  /** The JSON columns of a stored row as `change` leaves them; none where it holds no JSON. */
  const columnsChanged = (stored: Doc, change: (held: Doc) => void): Doc =>
    Object.fromEntries(
      ["line_rows", "lineRows", "box", "lines"].flatMap(column => {
        const json = jsonOf(stored[column]);
        if (json === undefined) return [];
        changedInside(json, change);
        const asText = typeof stored[column] === "string";
        return [[column, asText ? JSON.stringify(json) : json]];
      })
    );
  /** What names one stored row in its table: its id, or a language's row by its two keys. */
  const keyOf = ({ shared, stored }: StoredRow) =>
    (shared ? ["id"] : ["_parent", "_locale"]).map(column => ({
      column,
      op: "=",
      value: stored[column],
    }));
  /**
   * Change the JSON the entry's rows, its languages' rows and its field groups' hold, as an
   * earlier save left it; `change` is told whether the row is one every language shares.
   */
  const rewrite = async (
    slug: string,
    id: string,
    change: (held: Doc, shared: boolean) => void
  ): Promise<void> => {
    for (const row of await rowsOfEntry(slug, id)) {
      const next = columnsChanged(row.stored, held => change(held, row.shared));
      if (Object.keys(next).length === 0) continue;
      await t.adapter.update(row.table, next, { and: keyOf(row) } as never);
    }
  };
  /** Put `value` under the column's name in each place, with or without the field's own beside it. */
  const plant = async (
    slug: string,
    id: string,
    [column, name]: readonly [string, string],
    value: string,
    how: How
  ): Promise<void> => {
    let planted = 0;
    await rewrite(slug, id, (held, shared) => {
      if (how === "alone") delete held[name];
      // The level a row or the group itself is, not the one of an overlay's row ids.
      if (!shared) return;
      held[column] = value;
      planted += 1;
    });
    expect(planted).toBe(3);
  };
  const NOTE = ["row_note", "rowNote"] as const;
  /** The same in the versions of the entry that hold `version`, whose documents are read whole. */
  const plantInVersions = async (
    id: string,
    version: string,
    how: How
  ): Promise<void> => {
    let planted = 0;
    for (const stored of await t.adapter.select<Doc>("nextly_versions", {})) {
      const text = JSON.stringify(jsonOf(stored.snapshot) ?? null);
      if ((stored.entryId ?? stored.entry_id) !== id) continue;
      if (!text.includes(`"rowNote":"${version}"`)) continue;
      const snapshot = JSON.parse(text) as object;
      changedInside(snapshot, held => {
        if (held.rowNote !== version) return;
        held.row_note = "old";
        if (how === "alone") delete held.rowNote;
        planted += 1;
      });
      await t.adapter.update(
        "nextly_versions",
        {
          snapshot:
            typeof stored.snapshot === "string"
              ? JSON.stringify(snapshot)
              : snapshot,
        },
        { and: [{ column: "id", op: "=", value: stored.id }] } as never
      );
    }
    expect(planted).toBeGreaterThanOrEqual(3);
  };

  for (const slug of [PAGES, WORDS]) {
    it.each([
      ["a person", person],
      ["trusted code", trusted],
    ] as const)(
      `${slug}: %s reads the document and sends it back whole`,
      async (_who, as) => {
        for (const how of ["alone", "beside"] as const) {
          const id = await make(slug, { ...body(), status: "published" });
          await plant(slug, id, NOTE, "old", how);
          const doc = await read(slug, id, as);
          const own = inside(doc, "rowNote");
          const { title: _title, lineRows, box, card } = doc;
          (lineRows as Doc[])[0].rowWord = "changed";
          const status = "published";
          await save(
            slug,
            id,
            { title: "Again", lineRows, box, card, status },
            as
          );
          const after = await read(slug, id, as);
          expect(after.title).toBe("Again");
          expect(inside(after, "rowNote")).toEqual(own);
          expect(inside(after, "rowWord")).toEqual(["changed", "w", "w"]);
          if (how === "beside") expect(own).toEqual(["own", "own", "own"]);
          // However many saves follow, one that names less of the row among them.
          for (const next of [
            { title: "Third" },
            { box: { rowWord: "less" } },
            { title: "Fifth" },
          ]) {
            await save(slug, id, { ...next, status }, as);
          }
          const last = await read(slug, id, as);
          expect(JSON.stringify(last)).not.toContain('"rowNote":"old"');
          expect(inside(last, "rowWord")[1]).toBe("less");
        }
      }
    );

    it(`${slug}: duplicates it`, async () => {
      for (const how of ["alone", "beside"] as const) {
        const id = await make(slug, { ...body(), status: "published" });
        await plant(slug, id, NOTE, "old", how);
        const own = inside(await read(slug, id), "rowNote");
        const copy = (await t.nextly.duplicate({
          collection: slug,
          id,
          ...person,
        } as never)) as unknown as { item: Doc };
        const made = await read(slug, String(copy.item.id));
        expect(inside(made, "rowNote")).toEqual(own);
        expect(inside(made, "rowWord")).toEqual(["w", "w", "w"]);
      }
    });

    it.each(["a person", "trusted code", "a release"])(
      `${slug}: a held change stored so goes live by %s with the names it declares`,
      async who => {
        for (const how of ["alone", "beside"] as const) {
          const id = await make(slug, {
            ...body("live"),
            status: "published",
          });
          await save(slug, id, body("held"));
          await plantInVersions(id, "held", how);
          if (who === "a release") {
            const repo = new ReleasesRepository(t.adapter);
            const owner = await seedLiveAuthor(t).catch(() => EDITOR);
            const release = await repo.createRelease({
              title: "Launch",
              createdBy: owner,
            });
            await repo.addMember(
              {
                releaseId: release.id,
                scopeKind: "collection",
                scopeSlug: slug,
                entryId: id,
                locale: null,
                action: "publish",
                createdBy: EDITOR,
              },
              ANY_EDITABLE_STATE
            );
            await scheduleAsItStands(
              repo,
              release.id,
              new Date("2020-01-01T00:00:00Z"),
              "UTC"
            );
            await runDue(t);
            const [after] = await repo.findReleases({ ids: [release.id] });
            expect(
              after?.state,
              JSON.stringify(
                await t.nextly.releases.readiness({ releaseId: release.id })
              )
            ).toBe("published");
          } else {
            await save(
              slug,
              id,
              { status: "published" },
              who === "a person" ? person : trusted
            );
          }
          const live = await read(slug, id, trusted);
          expect(inside(live, "rowWord")).toEqual(["w", "w", "w"]);
          const notes = JSON.stringify(inside(live, "rowNote"));
          expect(notes).not.toContain("old");
          if (how === "beside") {
            expect(notes).toBe('["held","held","held"]');
          }
        }
      }
    );

    it(`${slug}: a version stored so is restored`, async () => {
      for (const how of ["alone", "beside"] as const) {
        const id = await make(slug, { ...body("first"), status: "published" });
        await plantInVersions(id, "first", how);
        await save(slug, id, { ...body("second"), status: "published" });
        const { items } = await t.nextly.versions.list({
          collection: slug,
          id,
          ...trusted,
        } as never);
        const oldest = items.at(-1);
        await t.nextly.versions.restore({
          collection: slug,
          id,
          versionNo: Number(oldest?.versionNo),
          _overwrite: true,
          ...person,
        } as never);
        await save(slug, id, { status: "published" });
        const live = await read(slug, id, trusted);
        expect(inside(live, "rowWord")).toEqual(["w", "w", "w"]);
        const notes = JSON.stringify(inside(live, "rowNote"));
        expect(notes).not.toContain("old");
        if (how === "beside") expect(notes).toBe('["first","first","first"]');
      }
    });

    it(`${slug}: keeps a value its writer may not set, stored under its column's name alone`, async () => {
      const id = await make(slug, { ...body(), status: "published" });
      await plant(slug, id, ["row_kept", "rowKept"], "set", "alone");
      const status = "published";
      // Sent back as it was read, and by a client that leaves out what is empty.
      for (const [word, sent] of [
        ["first", (read: Doc) => read],
        ["second", withoutEmpty],
      ] as const) {
        const { lineRows, box, card } = sent(await read(slug, id)) as Doc;
        (box as Doc).rowWord = word;
        await save(slug, id, { lineRows, box, card, status });
        const after = await read(slug, id, trusted);
        expect(inside(after, "rowWord")).toEqual(["w", word, "w"]);
        expect(inside(after, "row_kept")).toEqual(["set", "set", "set"]);
        expect(inside(after, "rowKept")).toEqual([null, null, null]);
      }
      // Sent anew under the column's name it is stored as it is sent, and is no value of the field.
      for (const as of [person, trusted]) {
        const box = { rowWord: "w", row_kept: "x" };
        await save(slug, id, { box, status }, as);
        const last = await read(slug, id, trusted);
        expect(inside(last, "row_kept")[1]).toBe("x");
        expect(inside(last, "rowKept")[1]).toBeNull();
      }
    });
  }
});

/** `value` without its empty keys, at every depth. */
function withoutEmpty(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutEmpty);
  if (typeof value !== "object" || value === null || value instanceof Date) {
    return value;
  }
  return Object.fromEntries(
    Object.entries(value).flatMap(([key, held]) =>
      held === null ? [] : [[key, withoutEmpty(held)]]
    )
  );
}

/** Apply every release that is due, as the job does. */
async function runDue(t: TestNextly): Promise<void> {
  await applyDueReleases({
    repository: new ReleasesRepository(t.adapter),
    mutations: createReleaseMutations({
      contentApi: t.nextly,
      lockServer: lockServerOf(t),
    }),
    runAs: {
      findUser: async id => ({ id, isActive: true }),
      listRoleSlugs: async () => [],
    },
  });
}
