/**
 * A language's held text that doesn't name the field group it is of, on a block whose field group
 * anyone may read whole: what a read rule of another field group guards by the same name is shown
 * to nobody and put live nowhere, and the rest is shown as it is. It stays held until a save changes
 * the text under that name, or the waiting change goes, and a site restore keeps it in history,
 * shown there to nobody. Text that names another field group than the block's is laid on it
 * in no part.
 *
 * In a list and in a field holding one block that offer the guarding field group, and in a list
 * that doesn't.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterAll, beforeAll, expect, it } from "vitest";

import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import {
  defineCollection,
  defineFieldGroup,
  fieldGroup,
  text,
} from "../../../config";
import { describeEachDialect } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { UNPLACED } from "../../i18n/shared-structure";

import { one, type Doc } from "./helpers/document-requests";
import {
  storedParts,
  storedVersion,
  storeInPart,
} from "./helpers/held-snapshots";
import { setAsideByARestore } from "./helpers/set-aside-by-a-restore";
import {
  FIRST,
  liveDocument,
  LOCALES,
  noteGroups,
  OTHERS,
  peopleOf,
  PLAIN,
  QUOTE,
  requestsOf,
  waiting,
  type Requests,
} from "./helpers/waiting-notes";

perLanguageStorageSuite();

const PAGES = "unnamed_text_pages";
const FIELDS = ["items", "block", "plains"] as const;
type Field = (typeof FIELDS)[number];
const [FR, DE] = OTHERS;

describeEachDialect("a held text that names no field group", dialect => {
  let t: TestNextly;
  let by: Requests;

  beforeAll(async () => {
    t = await createTestNextly({
      dialect,
      seedPublic: true,
      localization: { locales: [...LOCALES], defaultLocale: FIRST },
      fieldGroups: [
        ...noteGroups,
        defineFieldGroup({
          slug: "notes_filled",
          localized: true,
          fields: [
            text({ name: "words" }),
            text({ name: "note", defaultValue: "filled in" }),
          ],
        }),
      ],
      collections: [
        defineCollection({
          slug: PAGES,
          localized: true,
          status: true,
          versions: { drafts: true },
          access: { read: () => true },
          fields: [
            text({ name: "title" }),
            fieldGroup({
              name: "items",
              components: [QUOTE, PLAIN],
              repeatable: true,
            }),
            fieldGroup({ name: "block", components: [QUOTE, PLAIN] }),
            fieldGroup({ name: "plains", component: PLAIN, repeatable: true }),
            fieldGroup({
              name: "filled",
              component: "notes_filled",
              repeatable: true,
            }),
          ],
        }),
      ],
    });
    await peopleOf(t, [PAGES]);
    by = await requestsOf(t);
  }, 80_000);

  afterAll(async () => {
    await t?.destroy();
  });

  const holding = (field: Field, held: Doc): Doc => ({
    [field]: field === "block" ? held : [held],
  });
  const plain = (locale: string, id?: unknown): Doc => ({
    _componentType: PLAIN,
    ...(id === undefined ? {} : { id }),
    words: `words ${locale}`,
    note: `note ${locale}`,
  });
  const textsOf = async (
    who: "editor" | "writer",
    path: string,
    at: string,
    field: Field
  ) => {
    const held = one((await waiting(by[who], path, at))[field]);
    return [held?.words ?? null, held?.note ?? null];
  };

  /** A plain block waiting in every language, French's text `stored` as given under its id. */
  async function started(
    field: Field,
    stored: (id: string) => unknown = id => ({
      [id]: { words: "words fr", note: "note fr" },
    })
  ) {
    const path = await liveDocument(by, { pages: PAGES });
    await by.maker.ok(by.maker.save(path, FIRST, holding(field, plain(FIRST))));
    const id = String(one((await waiting(by.maker, path, FIRST))[field])?.id);
    for (const locale of OTHERS) {
      await by.maker.ok(
        by.maker.save(path, locale, holding(field, plain(locale, id)))
      );
      expect(await textsOf("writer", path, locale, field)).toEqual([
        `words ${locale}`,
        `note ${locale}`,
      ]);
    }
    await storeInPart(t, path, FR, { [field]: stored(id) });
    return { path, id };
  }

  it.each(FIELDS)(
    "keeps a guarded name's text held and unseen, and shows the rest: %s",
    async field => {
      const { path } = await started(field);
      const storedNote = async () =>
        JSON.stringify((await storedParts(t, path)).get(FR)).includes(
          "note fr"
        );
      for (const who of ["editor", "writer"] as const) {
        expect(await textsOf(who, path, FR, field), who).toEqual([
          "words fr",
          null,
        ]);
        expect(await textsOf(who, path, DE, field), who).toEqual([
          "words de",
          "note de",
        ]);
      }
      // Another field saved, then the block sent back as it was read: held still, and unseen.
      await by.editor.ok(by.editor.save(path, FR, { title: "titre" }));
      const read = await waiting(by.editor, path, FR);
      await by.editor.ok(by.editor.save(path, FR, { [field]: read[field] }));
      expect(await storedNote()).toBe(true);
      expect(await textsOf("editor", path, FR, field)).toEqual([
        "words fr",
        null,
      ]);
      // Written anew: shown to all, and what was held under that name is gone.
      const block = one((await waiting(by.editor, path, FR))[field]);
      await by.editor.ok(
        by.editor.save(path, FR, holding(field, { ...block, note: "typed" }))
      );
      for (const who of ["editor", "writer"] as const) {
        expect(await textsOf(who, path, FR, field), who).toEqual([
          "words fr",
          "typed",
        ]);
      }
      expect(await storedNote()).toBe(false);
    },
    60_000
  );

  it.each(FIELDS)(
    "puts none of a guarded name's text live: %s",
    async field => {
      const { path } = await started(field);
      const published = await by.maker.publish(path, { locales: "all" });
      expect(published.status, JSON.stringify(published.json)).toBe(200);
      const live = async (locale: string) => {
        const held = one((await by.visitor(path, locale))[field]);
        return [held?.words ?? null, held?.note ?? null];
      };
      expect(await live(FR)).toEqual(["words fr", null]);
      expect(await live(DE)).toEqual(["words de", "note de"]);
    },
    60_000
  );

  it.each(FIELDS)(
    "is kept whole in history by a site restore, and shown there to nobody: %s",
    async field => {
      const { path } = await started(field);
      // One of the two copies made after a save, one of the text as it was stored.
      if (field !== "block") {
        await by.editor.ok(by.editor.save(path, FR, { title: "titre" }));
      }
      const kept = await setAsideByARestore(t, by, path, LOCALES);
      const stored = (await storedVersion(t, kept.get(FR)!)).snapshot;
      expect(JSON.stringify(stored[field])).toContain('"note fr"');
      for (const who of ["maker", "editor", "writer"] as const) {
        const { snapshot } = await by[who].ok(
          by[who].send("GET", kept.get(FR)!)
        );
        const seen = JSON.stringify((snapshot as Doc)[field]);
        expect(seen, who).toContain('"words fr"');
        expect(seen, who).not.toContain("note fr");
        expect(seen, who).not.toContain("~");
      }
    },
    60_000
  );

  it.each(FIELDS)(
    "laid in no part where it names another field group: %s",
    async field => {
      const { path } = await started(field, id => ({
        [id]: { _componentType: QUOTE, words: "words fr", note: "note fr" },
      }));
      for (const who of ["editor", "writer"] as const) {
        expect(await textsOf(who, path, FR, field), who).toEqual([null, null]);
      }
    },
    60_000
  );

  it("held as a list of rows, or as JSON text, is told as one kept by row id", async () => {
    const quoted = (id: string) => [
      { id, _componentType: QUOTE, words: "words fr", note: "note fr" },
    ];
    for (const stored of [
      quoted,
      (id: string) => JSON.stringify(quoted(id)),
      (id: string) => JSON.stringify({ [id]: { note: "note fr" } }),
    ]) {
      const { path } = await started("items", stored);
      for (const who of ["editor", "writer"] as const) {
        expect((await textsOf(who, path, FR, "items"))[1], who).toBeNull();
      }
    }
  }, 60_000);

  it("goes live empty, and not as it was held, where its field declares a default", async () => {
    const path = await liveDocument(by, { pages: PAGES });
    const filled = (locale: string, id?: string) => ({
      filled: [
        {
          ...(id === undefined ? {} : { id }),
          words: `words ${locale}`,
          note: `note ${locale}`,
        },
      ],
    });
    await by.maker.ok(by.maker.save(path, FIRST, filled(FIRST)));
    const id = String(one((await waiting(by.maker, path, FIRST)).filled)?.id);
    await by.maker.ok(by.maker.save(path, FR, filled(FR, id)));
    await storeInPart(t, path, FR, {
      filled: { [id]: { words: "words fr", note: "note fr" } },
    });
    const published = await by.maker.publish(path, { locales: "all" });
    expect(published.status, JSON.stringify(published.json)).toBe(200);
    const live = one((await by.visitor(path, FR)).filled);
    expect(live?.words).toBe("words fr");
    expect(live?.note ?? null).toBeNull();
  }, 60_000);

  it.each([...FIELDS, "every field"] as const)(
    "is put back by no restore of the version a site restore kept: %s",
    async field => {
      const at = field === "every field" ? "items" : field;
      const { path } = await started(at);
      const kept = await setAsideByARestore(t, by, path, LOCALES);
      const { snapshot } = await storedVersion(t, kept.get(FR)!);
      // POPULATION CONTROL: it is stored there, told apart.
      expect(JSON.stringify(snapshot)).toContain(UNPLACED);
      const answer = await by.maker.send("POST", `${kept.get(FR)!}/restore`, {
        ...(field === "every field" ? {} : { fields: [field] }),
        _overwrite: true,
      });
      if (answer.status !== 200) {
        const { error } = answer.json as {
          error?: { data?: { errors?: { code?: unknown }[] } };
        };
        expect(
          error?.data?.errors?.map(({ code }) => code),
          JSON.stringify(answer.json)
        ).toEqual(["NOTHING_TO_RESTORE"]);
      }
      const nowhere = async () => {
        const found = JSON.stringify([
          [...(await storedParts(t, path))],
          await waiting(by.maker, path, FR),
          await by.visitor(path, FR),
        ]);
        expect(found, String(answer.status)).not.toContain(UNPLACED);
        expect(found, String(answer.status)).not.toContain("note fr");
      };
      await nowhere();
      const published = await by.maker.publish(path, { locales: "all" });
      expect(published.status, JSON.stringify(published.json)).toBe(200);
      await nowhere();
    },
    60_000
  );

  it.each(["published", "discarded"] as const)(
    "leaves with the language's waiting change, once it is %s",
    async how => {
      const { path, id } = await started("items");
      const published = await by.maker.publish(path, { locales: "all" });
      expect(published.status, JSON.stringify(published.json)).toBe(200);
      // Waiting again, holding nothing but what is live and the text kept beside it.
      await by.maker.ok(by.maker.save(path, FR, { title: "autre" }));
      await storeInPart(t, path, FR, {
        items: { [id]: { words: "words fr", note: "note fr" } },
      });
      const live = await by.maker.read(path, FR);
      await by.maker.ok(
        by.maker.save(path, FR, { title: live.title, items: live.items })
      );
      expect(JSON.stringify((await storedParts(t, path)).get(FR))).toContain(
        UNPLACED
      );
      expect((await waiting(by.maker, path, FR))._isWorkingDraft).toBe(true);
      const answer =
        how === "published"
          ? await by.maker.publish(path, { locales: [FR], shared: false })
          : await by.maker.discard(path, FR);
      expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
      expect((await storedParts(t, path)).has(FR)).toBe(false);
      expect((await waiting(by.maker, path, FR))._isWorkingDraft ?? false).toBe(
        false
      );
    },
    60_000
  );

  it.each(FIELDS)(
    "stays held where the block is live and another field is saved: %s",
    async field => {
      const path = await liveDocument(
        by,
        { pages: PAGES },
        holding(field, plain(FIRST))
      );
      const id = String(one((await by.maker.read(path, FIRST))[field])?.id);
      await by.maker.ok(
        by.maker.save(path, FR, {
          ...holding(field, { ...plain(FR, id), note: "live fr" }),
          status: "published",
        })
      );
      await by.maker.ok(by.maker.save(path, FR, holding(field, plain(FR, id))));
      await storeInPart(t, path, FR, {
        [field]: { [id]: { words: "words fr", note: "note fr" } },
      });
      // Shown as the block has it live, which a save of another field writes back.
      expect(await textsOf("writer", path, FR, field)).toEqual([
        "words fr",
        "live fr",
      ]);
      const stored = async () =>
        JSON.stringify((await storedParts(t, path)).get(FR));
      await by.editor.ok(by.editor.save(path, FR, { title: "titre" }));
      expect(await stored()).toContain("note fr");
      // The block sent back as it was read changes nothing of it either.
      const read = await waiting(by.editor, path, FR);
      await by.editor.ok(by.editor.save(path, FR, { [field]: read[field] }));
      expect(await stored()).toContain("note fr");
      expect(await textsOf("editor", path, FR, field)).toEqual([
        "words fr",
        "live fr",
      ]);
      await by.editor.ok(
        by.editor.save(
          path,
          FR,
          holding(field, { ...one(read[field]), note: "typed" })
        )
      );
      expect(await stored()).not.toContain("note fr");
    },
    60_000
  );

  it("stays held where its field declares a default and another field is saved", async () => {
    const path = await liveDocument(by, { pages: PAGES });
    await by.maker.ok(
      by.maker.save(path, FIRST, { filled: [{ words: "words en" }] })
    );
    const id = String(one((await waiting(by.maker, path, FIRST)).filled)?.id);
    await by.maker.ok(
      by.maker.save(path, FR, { filled: [{ id, words: "words fr" }] })
    );
    await storeInPart(t, path, FR, {
      filled: { [id]: { words: "words fr", note: "note fr" } },
    });
    await by.editor.ok(by.editor.save(path, FR, { title: "titre" }));
    expect(JSON.stringify((await storedParts(t, path)).get(FR))).toContain(
      "note fr"
    );
  }, 60_000);
});
