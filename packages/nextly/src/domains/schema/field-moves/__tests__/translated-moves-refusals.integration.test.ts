/**
 * The moves of text kept for each language that are still refused, each told why in its own words
 * and with nothing changed: through the Schema Builder's dialog, whose save writes no file, and
 * through `nextly migrate:create`, which writes none either.
 *
 * - Where only one of the two places keeps a value for each language, languages would be lost, or
 *   made up.
 * - Where the move is one of two changes to how a group or the entity keeps its text, each is a
 *   change of its own.
 * - Where a working draft holds the field at its old place, or clears the group it goes into,
 *   publishing it after the move would drop a change or hide the text; the file asks the database
 *   it runs on the same, on its way up and on its way back.
 */
import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { perLanguageStorageSuite } from "../../../../__tests__/storage-layout";
import { getConfiguredTestDialects } from "../../../../plugins/test-nextly";

import {
  closeProject,
  COLLECTION,
  FIELD_GROUP,
  group,
  idOf,
  KINDS,
  LOCALES,
  migrationsDir,
  number,
  openProject,
  parsed,
  Project,
  query,
  ROADS,
  text,
  UNTRANSLATED,
  untouched,
  valueAt,
  type Field,
  type Locale,
  type Move,
  type Subject,
  type Values,
} from "./translated-moves-support";

perLanguageStorageSuite();

vi.mock("../../../../cli/utils/config-loader", async importOriginal => ({
  ...(await importOriginal<
    typeof import("../../../../cli/utils/config-loader")
  >()),
  loadConfig: async () =>
    (await import("./translated-moves-support")).loadConfigFromTheSuite(),
}));

beforeEach(openProject);
afterEach(closeProject);

const TIMEOUT = 180_000;

const SUBTITLE = text("subtitle");
const SHARED_SUBTITLE = text("subtitle", { localized: false });
const INTO_META: Move = { from: ["subtitle"], to: ["meta", "subtitle"] };
const OUT_OF_META: Move = { from: ["meta", "subtitle"], to: ["subtitle"] };
/** A group that keeps other text for each language, with `more` in it. */
const meta = (...more: Field[]) =>
  group("meta", [text("tag"), number("rank"), ...more]);

/** Asserts a move is refused in `words`, and that nothing of the project changed with it. */
async function expectRefused(
  project: Project,
  fields: Field[],
  moves: Move[],
  words: string
): Promise<void> {
  const before = await untouched(project);
  const refused = await project.move(fields, moves);
  expect(refused).toBeDefined();
  expect(refused, refused).toContain(words);
  await project.restart();
  expect(await untouched(project)).toEqual(before);
}

describe.each(getConfiguredTestDialects())(
  "a move of text kept for each language that is refused (%s)",
  dialect => {
    describe.each(ROADS)("through %s", road => {
      const LOSES =
        "subtitle keeps a value for each language, and the group it would move into keeps one value for every language, so moving it would lose languages. This is not available yet.";
      const MAKES_UP =
        "subtitle keeps one value for every language, and where it would move keeps a value for each language. This is not available yet.";

      describe.each(KINDS)("on $named", ({ subject }) => {
        const shared = (...inside: Field[]) =>
          group("box", [number("rank"), ...inside], { localized: false });

        it.each([
          {
            way: "into a group that keeps one value for every language",
            before: [text("note"), SUBTITLE, shared()],
            after: [text("note"), shared(SUBTITLE)],
            move: { from: ["subtitle"], to: ["box", "subtitle"] },
            words: LOSES,
          },
          {
            way: "a text such a group keeps once, out of it",
            before: [text("note"), shared(SUBTITLE)],
            after: [text("note"), SUBTITLE, shared()],
            move: { from: ["box", "subtitle"], to: ["subtitle"] },
            words: MAKES_UP,
          },
          {
            way: "a shared text, into a group where it would be kept for each language",
            before: [text("note"), SHARED_SUBTITLE, meta()],
            after: [text("note"), meta(SUBTITLE)],
            move: INTO_META,
            words: MAKES_UP,
          },
        ])("$way", async ({ before, after, move, words }) => {
          const project = await Project.create(road, dialect, subject, before);
          for (const locale of LOCALES) {
            await project.write("one", locale, {
              note: `n ${locale}`,
              ...(move.from.length === 1
                ? { subtitle: `text ${locale}` }
                : { box: { rank: 1, subtitle: `text ${locale}` } }),
            });
          }
          await expectRefused(project, after, [move], words);
        });
      });

      it.each([
        {
          way: "a group that itself holds text kept for each language, into another",
          before: [group("inner", [number("depth"), SUBTITLE]), meta()],
          after: [meta(group("inner", [number("depth"), SUBTITLE]))],
          move: { from: ["inner"], to: ["meta", "inner"] },
          words:
            "inner cannot be moved into or out of meta: meta keeps the text inside it for each language",
        },
        {
          way: "a repeater that holds such text, out of a group",
          before: [
            meta({ name: "rows", type: "repeater", fields: [text("line")] }),
          ],
          after: [
            { name: "rows", type: "repeater", fields: [text("line")] },
            meta(),
          ],
          move: { from: ["meta", "rows"], to: ["rows"] },
          words:
            "rows cannot be moved into or out of meta: meta keeps the text inside it for each language",
        },
      ])("$way", async ({ before, after, move, words }) => {
        const project = await Project.create(
          road,
          dialect,
          UNTRANSLATED,
          before
        );
        await project.write("one", "en", { meta: { tag: "t", rank: 1 } });
        await expectRefused(project, after, [move], words);
      });

      it.each([
        {
          change: "starts keeping other text",
          before: [SUBTITLE, group("meta", [number("rank")])],
          after: [group("meta", [number("rank"), SUBTITLE, text("extra")])],
          move: INTO_META,
        },
        {
          change: "stops keeping other text",
          before: [group("meta", [number("rank"), SUBTITLE, text("tag")])],
          after: [SUBTITLE, group("meta", [number("rank")])],
          move: OUT_OF_META,
        },
      ])(
        "in a save where the group also $change for each language",
        async ({ before, after, move }) => {
          const project = await Project.create(
            road,
            dialect,
            COLLECTION,
            before
          );
          await project.write("one", "en", {
            ...(move.from.length === 1 ? { subtitle: "Hello" } : {}),
            meta: {
              rank: 1,
              ...(move.from.length === 1 ? {} : { subtitle: "Hello" }),
            },
          });
          await expectRefused(
            project,
            after,
            [move],
            "meta also starts or stops keeping other text for each language in this save. Save that change first, then move subtitle."
          );
        }
      );

      it("out of a group onto a column kept unique within each language", async () => {
        const unique = text("subtitle", { unique: true });
        const project = await Project.create(road, dialect, COLLECTION, [
          meta(unique),
        ]);
        await project.write("one", "en", { meta: { subtitle: "Hello" } });
        await expectRefused(
          project,
          [unique, meta()],
          [OUT_OF_META],
          "subtitle is unique where it moves to, within each language. Move it first, then make it unique in a later save."
        );
      });

      it.each([
        { turned: "on", subject: UNTRANSLATED },
        { turned: "off", subject: COLLECTION },
      ])(
        "in a save where translation is turned $turned",
        async ({ subject }) => {
          const before = [SUBTITLE, meta()];
          const project = await Project.create(road, dialect, subject, before);
          await project.write("one", "en", { subtitle: "Hello" });
          await expectRefusedWhileTranslationTurns(
            project,
            [meta(SUBTITLE)],
            [INTO_META]
          );
        }
      );

      /** The same change with the entity's translation switch the other way in it. */
      async function expectRefusedWhileTranslationTurns(
        project: Project,
        fields: Field[],
        moves: Move[]
      ): Promise<void> {
        const before = await untouched(project);
        const localized = !project.subject.localized;
        const refused = await project.move(fields, moves, { localized });
        expect(refused).toBeDefined();
        expect(refused, refused).toContain(
          "Translation is turned on or off for this collection in the same save. Save that change first, then move the field."
        );
        await project.restart();
        expect(await untouched(project)).toEqual(before);
      }

      it("of a field group held in a group, whose text the move would not carry", async () => {
        const holder = { slug: "tmv_holder" };
        const card = {
          name: "card",
          type: "component",
          component: FIELD_GROUP.slug,
        };
        const project = await Project.create(
          road,
          dialect,
          {
            ...FIELD_GROUP,
            holder: { slug: holder.slug, fields: [group("box", [card])] },
          },
          [SUBTITLE, meta()]
        );
        await expectRefused(
          project,
          [meta(SUBTITLE)],
          [INTO_META],
          `subtitle cannot be moved: the field group ${FIELD_GROUP.slug} is placed inside a group or repeater in the collection ${holder.slug}, whose stored values this move would not carry. This is not available yet.`
        );
      });
    });

    // The Schema Builder gives every group a name.
    it("through migrate:create, a field in a group with no name, whose text is kept once", async () => {
      const wrapper = (...inside: Field[]): Field => ({
        type: "group",
        fields: [number("width"), ...inside],
      });
      const project = await Project.create(
        "migrate:create",
        dialect,
        COLLECTION,
        [text("note"), wrapper(SUBTITLE), meta()]
      );
      await project.write("one", "en", { subtitle: "Hello", note: "n" });
      await expectRefused(
        project,
        [text("note"), wrapper(), meta(SUBTITLE)],
        [INTO_META],
        "subtitle is in a group with no name, where its text has no place of its own for each language yet. Move it out of that group first."
      );
    });

    it("through migrate:create, where the newest snapshot does not record the group's language column", async () => {
      const project = await Project.create(
        "migrate:create",
        dialect,
        COLLECTION,
        [text("note"), meta(SUBTITLE)]
      );
      await project.write("one", "en", { meta: { subtitle: "Hello" } });
      const folder = join(migrationsDir(), "meta");
      for (const name of readdirSync(folder)) {
        if (!name.endsWith(".snapshot.json")) continue;
        const path = join(folder, name);
        const file = JSON.parse(readFileSync(path, "utf-8")) as {
          snapshot: { tables: { overlayColumns?: string[] }[] };
        };
        for (const table of file.snapshot.tables) delete table.overlayColumns;
        writeFileSync(path, JSON.stringify(file, null, 2));
      }
      await expectRefused(
        project,
        [text("note"), SUBTITLE, meta()],
        [OUT_OF_META],
        "The latest migration does not record where subtitle keeps its text for each language. Run nextly migrate:create without the move first, then move it."
      );
    });

    describe("while a working draft waits", () => {
      const DRAFTED: Subject = {
        ...COLLECTION,
        settings: { status: true, versions: { drafts: true } },
      };
      const NOTE = text("note");
      const ROW = [NOTE, SUBTITLE, number("views"), meta()];
      const GROUPED = [NOTE, number("views"), meta(SUBTITLE)];
      const PLACES = [
        { way: "into a group", before: ROW, after: GROUPED, move: INTO_META },
        {
          way: "out of a group",
          before: GROUPED,
          after: ROW,
          move: OUT_OF_META,
        },
      ];
      const valuesAt = (move: Move, value: string): Values =>
        move.from.length === 1
          ? { subtitle: value, meta: { tag: "t", rank: 1 } }
          : { meta: { tag: "t", rank: 1, subtitle: value } };

      /** An entry published in both languages, its text at `move`'s old place. */
      async function publish(project: Project, move: Move): Promise<void> {
        for (const locale of LOCALES) {
          await project.write("one", locale, {
            ...valuesAt(move, `live ${locale}`),
            note: `n ${locale}`,
            views: 1,
            status: "published",
          });
        }
      }

      /**
       * The working draft an unpublished change of `values` leaves, written straight to where
       * drafts are kept: a collection the Schema Builder makes keeps drafts only for a workflow.
       */
      async function plantDraft(
        project: Project,
        locale: Locale | null,
        values: Values
      ): Promise<void> {
        const now = new Date();
        await project.t.adapter.insert("nextly_versions", {
          id: randomUUID(),
          scopeKind: "collection",
          scopeSlug: project.subject.slug,
          entryId: await idOf(project.t, project.subject, "one"),
          locale,
          versionNo: null,
          status: "draft",
          isAutosave: false,
          snapshot: values,
          createdAt: now,
          updatedAt: now,
        });
      }

      /** Holds `values` as the entry's unpublished change in `locale`. */
      async function hold(
        project: Project,
        locale: Locale,
        values: Values
      ): Promise<void> {
        await project.t.nextly.update({
          collection: project.subject.slug as never,
          id: (await idOf(project.t, project.subject, "one")) as never,
          locale,
          draft: true,
          data: { ...values, _overwrite: true } as never,
          overrideAccess: true,
        } as never);
        const held = await query<{ snapshot: unknown }>(
          project.t,
          "SELECT snapshot FROM nextly_versions WHERE version_no IS NULL AND status = 'draft'"
        );
        // Every value sent waits in a draft, whichever part of it holds the value.
        const waiting = held.map(({ snapshot }) => parsed(snapshot) as Values);
        for (const name of Object.keys(values)) {
          expect(
            waiting.some(snapshot => Object.hasOwn(snapshot, name)),
            `${name} in ${JSON.stringify(waiting)}`
          ).toBe(true);
        }
      }

      it.each(PLACES)(
        "$way, holding the field in one language: the dialog's save is refused",
        async ({ before, after, move }) => {
          const project = await Project.create(
            "the Schema Builder",
            dialect,
            COLLECTION,
            before
          );
          await project.write("one", "en", valuesAt(move, "live"));
          await plantDraft(project, "es", valuesAt(move, "pendiente"));
          await expectRefused(
            project,
            after,
            [move],
            "subtitle has unpublished changes in a working draft of 1 entry, which keeps it where it was. Publish or discard those drafts first, then move subtitle."
          );
        }
      );

      it("into a group the draft clears: the dialog's save is refused, naming the group", async () => {
        const project = await Project.create(
          "the Schema Builder",
          dialect,
          COLLECTION,
          ROW
        );
        await project.write("one", "en", valuesAt(INTO_META, "live"));
        // What every language shares of the group, cleared, in the draft that holds that part.
        await plantDraft(project, null, { meta: null });
        const before = await untouched(project);
        const refused = await project.move(GROUPED, [INTO_META]);
        expect(refused, refused).toMatch(/FIELD_MOVE_REFUSED.*meta.*draft/s);
        await project.restart();
        expect(await untouched(project)).toEqual(before);
      });

      it.each(PLACES)(
        "$way: the file stops on the database it runs on, up and down, before it changes anything",
        { timeout: TIMEOUT },
        async ({ before, after, move }) => {
          const project = await Project.create(
            "migrate:create",
            dialect,
            DRAFTED,
            before
          );
          await project.moved(after, [move]);

          const second = await project.deployed(before);
          await publish(second, move);
          await hold(second, "es", valuesAt(move, "pendiente"));
          const start = await untouched(second);
          const up = await second.migrateTo(after);
          expect(up.ok).toBe(false);
          expect(up.said).toMatch(/publish_or_discard_drafts_of/);
          expect(await untouched(second)).toEqual(start);

          // On the way back, a draft written since the move holds the new place. The second
          // database's start closed this one's, so it is started again, as moved.
          const back: Move = { from: move.to, to: move.from };
          await project.restart(after);
          await publish(project, back);
          await hold(project, "es", valuesAt(back, "pendiente"));
          const moved = await untouched(project);
          const down = await project.rollBackTo(before, project.changes());
          expect(down.ok).toBe(false);
          expect(down.said).toMatch(/publish_or_discard_drafts_of/);
          await project.restart(after);
          expect(await untouched(project)).toEqual(moved);
        }
      );

      it("into a group the draft clears: the file stops on the database it runs on", async () => {
        const project = await Project.create(
          "migrate:create",
          dialect,
          DRAFTED,
          ROW
        );
        await project.moved(GROUPED, [INTO_META]);
        const second = await project.deployed(ROW);
        await publish(second, INTO_META);
        await hold(second, "en", { meta: null });
        const start = await untouched(second);
        const up = await second.migrateTo(GROUPED);
        expect(up.ok).toBe(false);
        expect(up.said).toMatch(/publish_or_discard_drafts_of/);
        expect(await untouched(second)).toEqual(start);
      });

      it("of what every language shares, the group's own values among it: the field moves, and publishing the draft keeps every language's text", async () => {
        const project = await Project.create(
          "migrate:create",
          dialect,
          DRAFTED,
          ROW
        );
        await publish(project, INTO_META);
        // A change of a shared value alone, whose draft holds the group as every language shares it.
        await hold(project, "en", { views: 9 });

        await project.moved(GROUPED, [INTO_META]);

        const texts = async () => {
          const out: Values = {};
          for (const locale of LOCALES) {
            out[locale] = valueAt(await project.read("one", locale), [
              "meta",
              "subtitle",
            ]);
          }
          return out;
        };
        expect(await texts()).toEqual({ en: "live en", es: "live es" });

        await project.write("one", "en", { status: "published" });

        expect(await texts()).toEqual({ en: "live en", es: "live es" });
        expect(await project.read("one", "es")).toMatchObject({
          views: 9,
          meta: { tag: "t", rank: 1 },
        });
      });
    });
  }
);
