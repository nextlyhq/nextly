/**
 * Removals judged where the rows they take are named apart from the caller's
 * read: a Single's shared part published alone, two removed instances
 * sharing an id in different tables, a removed descendant told as hidden by
 * its own parent's placement, and a zone's one instance sent under no id,
 * kept to the row its save names.
 */

import { randomUUID } from "node:crypto";

import { afterEach, describe, expect, it } from "vitest";

import {
  defineCollection,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  pluginField,
  text,
} from "../../../config";
import {
  grantTo,
  userWhoMay,
} from "../../../__tests__/fixtures/permission-holders";
import { Nextly } from "../../../direct-api/nextly";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { nameStoredInstance } from "../one-instance";
import { zoneLeftOut } from "../services/field-group-left-out";
import { writeFieldGroupType } from "../storage/field-group-type-key";

import {
  guard,
  guardPlugin,
  guarding,
  outcome,
  switchGuardPlugin,
  type Doc,
} from "./removal-judgement-fixtures";

/**
 * A Single's change of its shared part alone, published: its pending change
 * holds the instance's structure and shared values, never the text kept per
 * language, and the publish keeps each kept row's text as it is. So a kept
 * row's translated judging field is not dropped by it, while a row the change
 * removes is, in every language.
 */
describe.each(getConfiguredTestDialects())(
  "a Single's shared part published alone, judged as it writes (%s)",
  (dialect: TestDialect) => {
    let t: TestNextly | undefined;
    const SLUG = "sharedguardhome";

    afterEach(async () => {
      guarding.on = true;
      await t?.destroy();
      t = undefined;
    });

    async function boot() {
      t = await createTestNextly({
        ...(dialect === "sqlite" ? {} : { dialect }),
        plugins: [switchGuardPlugin],
        // Drafts kept by part: the shared part's change is held apart.
        perLanguageStorage: true,
        localization: { locales: ["en", "de"], defaultLocale: "en" },
        fieldGroups: [
          defineFieldGroup({
            slug: "slideguard",
            localized: true,
            fields: [
              text({ name: "heading" }),
              {
                // Shared by every language, its guard kept per language.
                name: "slides",
                type: "repeater",
                fields: [
                  pluginField({
                    name: "guard",
                    type: "switch-guard",
                    localized: true,
                  }),
                ],
              } as never,
            ],
          }),
        ],
        singles: [
          defineSingle({
            slug: SLUG,
            localized: true,
            status: true,
            versions: { drafts: true },
            fields: [
              text({ name: "title" }),
              text({ name: "author", localized: false }),
              fieldGroup({ name: "one", component: "slideguard" }),
            ],
          }),
        ],
      } as never);
      const singles = t.getService("singleEntryService");
      const save = (data: Doc) =>
        singles.update(
          SLUG,
          { ...data, _overwrite: true },
          { overrideAccess: true, locale: "en" }
        );
      const live = async () =>
        ((
          await singles.get(SLUG, {
            overrideAccess: true,
            locale: "en",
            fallbackLocale: false,
          })
        ).data ?? {}) as Doc;
      const publishShared = () =>
        singles.publishParts(
          { slug: SLUG, overrideAccess: true, data: { _overwrite: true } },
          { direction: "publish", locales: [], shared: true } as never
        );
      const first = await save({
        title: "Home",
        author: "Bea",
        one: { heading: "Hello", slides: [{ guard: "kept" }] },
        status: "published",
      });
      expect(first.success, JSON.stringify(first)).toBe(true);
      return { save, live, publishShared };
    }

    /** The live document as a form sends it back: no status, so a save of it is held. */
    function form(doc: Doc): Doc {
      const { status: _status, ...rest } = doc;
      return rest;
    }

    it("keeps a kept row's translated guard, which the shared part does not hold", async () => {
      const { save, live, publishShared } = await boot();
      const before = form(await live());
      // The whole form, its shared author changed: held.
      const held = await save({ ...before, author: "Ada" });
      expect(held.success, JSON.stringify(held)).toBe(true);
      expect((await live()).author).toBe("Bea");

      const published = await publishShared();

      expect(published.success, JSON.stringify(published)).toBe(true);
      const after = await live();
      expect(after.author).toBe("Ada");
      expect(((after.one as Doc).slides as Doc[]).map(s => s.guard)).toEqual([
        "kept",
      ]);
    });

    it("still judges a row the shared part removes", async () => {
      const { save, live, publishShared } = await boot();
      const before = form(await live());
      // Held with the guard off, the row taken out; judged as it goes live.
      guarding.on = false;
      const held = await save({
        ...before,
        author: "Ada",
        one: { ...(before.one as Doc), slides: [] },
      });
      expect(held.success, JSON.stringify(held)).toBe(true);
      guarding.on = true;

      const said = await outcome(publishShared());

      expect(said).toContain("slides[0].guard");
      expect(said).toContain("A guarded value may not be dropped");
      const after = await live();
      expect(after.author).toBe("Bea");
      expect(((after.one as Doc).slides as Doc[]).map(s => s.guard)).toEqual([
        "kept",
      ]);
    });
  }
);

/**
 * Two field groups placed side by side in one instance, each stored in a
 * table of its own under the same instance id, which each table allows on
 * its own. Clearing the instance takes both, and each is judged by its own
 * stored row: the first's kept guard refuses the clear, whichever table is
 * read last.
 */
describe.each(getConfiguredTestDialects())(
  "two removed instances sharing an id in different tables (%s)",
  (dialect: TestDialect) => {
    let t: TestNextly | undefined;

    afterEach(async () => {
      await t?.destroy();
      t = undefined;
    });

    it.each([
      ["first", "second"],
      ["second", "first"],
    ])(
      "judges each by its own row, the %s holding the kept guard",
      async (keeps: string, empty: string) => {
        t = await createTestNextly({
          ...(dialect === "sqlite" ? {} : { dialect }),
          plugins: [guardPlugin],
          localization: { locales: ["en", "de"], defaultLocale: "en" },
          fieldGroups: [
            defineFieldGroup({ slug: "pairleft", fields: [guard()] }),
            defineFieldGroup({ slug: "pairright", fields: [guard()] }),
            defineFieldGroup({
              slug: "pairnote",
              fields: [
                text({ name: "label" }),
                fieldGroup({ name: "first", component: "pairleft" }),
                fieldGroup({ name: "second", component: "pairright" }),
              ],
            }),
          ],
          collections: [
            defineCollection({
              slug: "pairpages",
              fields: [
                text({ name: "title" }),
                fieldGroup({ name: "parent", component: "pairnote" }),
              ],
            }),
          ],
        } as never);
        const trusted = new Nextly({ overrideAccess: true });
        const { item } = await trusted.create({
          collection: "pairpages",
          data: {
            title: "Home",
            parent: {
              label: "p",
              [keeps]: { guard: "kept" },
              [empty]: { guard: "" },
            },
          },
        } as never);
        const id = String((item as Doc).id);
        const ids = async (table: string) =>
          (await t!.adapter.select<Doc>(table, {})).map(row => String(row.id));
        // Both under one id, each in its own table: a write given a UUID keeps
        // it where its own table holds no row of it (`usableGivenInstanceId`).
        const shared = randomUUID();
        for (const table of ["fg_pairleft", "fg_pairright"]) {
          const [was] = await ids(table);
          await t.adapter.update(
            table,
            { id: shared },
            { and: [{ column: "id", op: "=", value: was }] }
          );
        }
        expect(await ids("fg_pairleft")).toEqual([shared]);
        expect(await ids("fg_pairright")).toEqual([shared]);

        const said = await outcome(
          trusted.update({
            collection: "pairpages",
            id,
            data: { parent: null, _overwrite: true },
          } as never)
        );

        expect(said).toContain("A kept guard may not be dropped");
        expect(await ids("fg_pairleft")).toEqual([shared]);
        expect(await ids("fg_pairright")).toEqual([shared]);
      }
    );
  }
);

/**
 * Two removed instances stored in tables of their own under the same id,
 * each holding a field group beneath it: the descendant of the one whose
 * placement the caller may not read is told as hidden, by its own parent's
 * placement, never the other's.
 */
describe.each(getConfiguredTestDialects())(
  "a removed descendant judged by its own parent's placement (%s)",
  (dialect: TestDialect) => {
    let t: TestNextly | undefined;
    const CALLER = { id: "anc-writer", isActive: true };

    afterEach(async () => {
      await t?.destroy();
      t = undefined;
    });

    it.each(["one", "two"])(
      "withholds what the descendant under %s holds, its placement hidden",
      async (hidden: string) => {
        const placement = (slug: string) =>
          fieldGroup({
            name: "held",
            component: "ancleaf",
            ...(slug === hidden ? { access: { read: () => false } } : {}),
          });
        t = await createTestNextly({
          ...(dialect === "sqlite" ? {} : { dialect }),
          plugins: [guardPlugin],
          localization: { locales: ["en", "de"], defaultLocale: "en" },
          fieldGroups: [
            defineFieldGroup({ slug: "ancleaf", fields: [guard()] }),
            defineFieldGroup({ slug: "ancone", fields: [placement("one")] }),
            defineFieldGroup({ slug: "anctwo", fields: [placement("two")] }),
            defineFieldGroup({
              slug: "ancroot",
              fields: [
                text({ name: "label" }),
                fieldGroup({ name: "one", component: "ancone" }),
                fieldGroup({ name: "two", component: "anctwo" }),
              ],
            }),
          ],
          collections: [
            defineCollection({
              slug: "ancpages",
              fields: [
                text({ name: "title" }),
                fieldGroup({ name: "root", component: "ancroot" }),
              ],
            }),
          ],
        } as never);
        const handle = t;
        await userWhoMay(handle, CALLER.id, "read", ["ancpages"]);
        await grantTo(handle, CALLER.id, "update", ["ancpages"]);
        const guarded = (slug: string) => ({
          held: { guard: slug === hidden ? "kept" : "free" },
        });
        const { item } = await new Nextly({ overrideAccess: true }).create({
          collection: "ancpages",
          data: {
            title: "Home",
            root: { label: "r", one: guarded("one"), two: guarded("two") },
          },
        } as never);
        const id = String((item as Doc).id);
        // Both parents under one id, each in its own table, their descendants
        // beneath that id: each table allows it on its own.
        const shared = randomUUID();
        for (const table of ["fg_ancone", "fg_anctwo"]) {
          const [was] = await handle.adapter.select<Doc>(table, {});
          await handle.adapter.update(
            table,
            { id: shared },
            { and: [{ column: "id", op: "=", value: String(was!.id) }] }
          );
          await handle.adapter.update(
            "fg_ancleaf",
            { _parent_id: shared },
            {
              and: [
                { column: "_parent_id", op: "=", value: String(was!.id) },
                { column: "_parent_table", op: "=", value: table },
              ],
            }
          );
        }

        const said = await outcome(
          handle
            .getService("collectionsHandler")
            .updateEntry(
              {
                collectionName: "ancpages",
                entryId: id,
                user: CALLER,
                overrideAccess: false,
              } as never,
              { root: null, _overwrite: true }
            )
            .then(result => {
              if ((result as { success?: boolean }).success === false) {
                throw result;
              }
              return result;
            })
        );

        expect(said).toContain("UNREADABLE_FIELD");
        expect(said).not.toContain("A kept guard may not be dropped");
        expect(await handle.adapter.select("fg_ancleaf", {})).toHaveLength(2);
      }
    );
  }
);

/**
 * A zone holding one instance whose table holds more than one row of the
 * field group sent (a zone that held a list before its definition changed):
 * the instance, sent under no id, is the row its save names
 * (`nameStoredInstance`), and every other row is the removal judged.
 */
describe("a zone's one instance sent under no id, beside several stored rows", () => {
  it("is judged keeping the row its save keeps, every other left out", () => {
    const table = "fg_keptnote";
    const existing = new Map(
      ["first", "second", "third"].map(id => [
        id,
        { row: { id } as never, tableName: table },
      ])
    );
    const metas = new Map([
      ["keptnote", { slug: "keptnote", tableName: table, fields: [] } as never],
    ]);
    const sent: Doc = { heading: "two" };
    writeFieldGroupType(sent, "keptnote");
    // What the save names the instance as, on a copy: the judgement reads it as sent.
    const named: { id?: string } = {};
    nameStoredInstance({ repeatable: false } as never, named, table, existing);

    const leftOut = zoneLeftOut(existing, metas, [sent], true).map(each =>
      String(each.row.id)
    );
    expect(named.id).toBeDefined();
    expect(leftOut).toEqual([...existing.keys()].filter(id => id !== named.id));
  });
});
