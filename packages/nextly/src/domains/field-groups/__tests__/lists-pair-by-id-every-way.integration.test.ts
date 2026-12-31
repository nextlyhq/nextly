/**
 * Lists pair their rows by id alone, on an entry and on a Single, through a repeater, a list
 * inside a list, and a field-group list as the editor sends it:
 * - a held resend of a repeater whose ids were stripped, beside stored rows its writer may not
 *   change, is refused for the ids, and nothing slides onto another row when it is published;
 * - rows of a list inside a list keep their values by id when the outer rows are swapped;
 * - removing the only protected instance and adding a new one, with the id the editor gives a new
 *   instance, keeps the protected one and adds the new one;
 * - a field's one instance of several, published without its id, is the stored one: written once,
 *   its protected value kept, never two instances in a field that holds one;
 * - a field-group list the entity's own rules keep from the writer is never refused for its ids:
 *   it is not written, and the rest of the save is;
 * - a field-group list inside a field group's instance, resent without ids beside a protected
 *   stored instance, is refused for the ids as one on the document is, its instance sent without
 *   its own id and its rule reading the id included, and its rule reading what the list holds,
 *   judged as the list is written;
 * - a copy of an instance sent under a repeat of its id is refused, and takes nothing;
 * - a version restore of rows saved without ids is never refused for them.
 */
// Set before the harness boots: signing API keys reads it once.
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { randomUUID } from "node:crypto";

import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { superAdminUser } from "../../../__tests__/fixtures/permission-holders";
import {
  defineCollection,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  group,
  number,
  repeater,
  text,
} from "../../../config";
import {
  describeEachDialect,
  STORAGE_MODES,
} from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { versionsTables } from "../../../schemas/versions";
import type { VersionsDbApi } from "../../versions/db-api";
import { VersionsRepository } from "../../versions/versions-repository";

import { documentRequests, one, type Doc } from "./helpers/document-requests";

const WRITER = "pairs-by-id-writer";
const MAKER = "pairs-by-id-maker";
const notTheWriter = ({ user }: { user?: { id?: string } | null }) =>
  user?.id !== WRITER;
const ENTITIES = ["entry", "Single"] as const;

describeEachDialect("lists pair by id", dialect => {
  describe.each(STORAGE_MODES)("$name", ({ perLanguageStorage }) => {
    let t: TestNextly;
    let singles = 0;

    const fields = () => [
      text({ name: "title" }),
      // A value the writer may not change on a stored row.
      repeater({
        name: "lines",
        fields: [
          text({ name: "words" }),
          text({ name: "mark", access: { update: notTheWriter } }),
          number({ name: "pieces" }),
        ],
      }),
      repeater({
        name: "sections",
        fields: [
          text({ name: "words" }),
          repeater({
            name: "items",
            fields: [
              text({ name: "words" }),
              text({ name: "secret", access: { update: notTheWriter } }),
            ],
          }),
        ],
      }),
      fieldGroup({ name: "cards", component: "card", repeatable: true }),
      // One instance of several, a value of it the writer may not change.
      fieldGroup({ name: "lead", components: ["gem", "pearl"] }),
      // A list the writer may not change at all, whose instances' `secret` no one but the maker
      // may set on a new one.
      fieldGroup({
        name: "badges",
        component: "badge",
        repeatable: true,
        access: { update: notTheWriter },
      }),
      // A field group whose instance holds a list of instances with a protected value.
      fieldGroup({ name: "shelf", component: "shelf" }),
      // A repeater whose rows declare their own `id`, which the writer may not change.
      repeater({
        name: "codes",
        fields: [
          text({ name: "id", access: { update: notTheWriter } }),
          number({ name: "quantity" }),
        ],
      }),
      // The same, with a value no one may change once its row is private.
      repeater({
        name: "notes",
        fields: [
          text({ name: "id", access: { update: notTheWriter } }),
          text({ name: "kind" }),
          text({
            name: "secret",
            access: { update: ({ data }) => data?.kind !== "private" },
          }),
        ],
      }),
      // One instance of several in a named group, and in a field group's instance.
      group({
        name: "box",
        fields: [fieldGroup({ name: "lead", components: ["gem", "pearl"] })],
      }),
      fieldGroup({ name: "stand", component: "stand" }),
      // Instances holding a list of instances with a protected value; and the same list, which the
      // holding field group's own rule keeps from the writer.
      fieldGroup({ name: "decks", component: "deck", repeatable: true }),
      fieldGroup({ name: "vaults", component: "vault", repeatable: true }),
      // A field group whose list of instances its rule lets change only on a stored instance.
      fieldGroup({ name: "locker", component: "locker" }),
      // A field group whose list of instances its rule lets change only while it holds several.
      fieldGroup({ name: "drawer", component: "drawer" }),
      // A list whose instances' value only the maker may set on a new one, which the entity's rule
      // lets change only while the cards list holds an instance.
      fieldGroup({
        name: "tiles",
        component: "tile",
        repeatable: true,
        access: {
          update: ({ data }) =>
            ((data as { cards?: unknown[] } | undefined)?.cards?.length ?? 0) >
            0,
        },
      }),
    ];

    beforeAll(async () => {
      t = await createTestNextly({
        dialect,
        perLanguageStorage,
        fieldGroups: [
          defineFieldGroup({
            slug: "card",
            fields: [
              text({ name: "words" }),
              text({ name: "secret", access: { update: notTheWriter } }),
            ],
          }),
          defineFieldGroup({
            slug: "gem",
            fields: [
              text({ name: "words" }),
              text({ name: "secret", access: { update: notTheWriter } }),
            ],
          }),
          defineFieldGroup({
            slug: "pearl",
            fields: [text({ name: "words" })],
          }),
          defineFieldGroup({
            slug: "deck",
            fields: [
              text({ name: "label" }),
              fieldGroup({
                name: "badges",
                component: "card",
                repeatable: true,
              }),
            ],
          }),
          defineFieldGroup({
            slug: "vault",
            fields: [
              text({ name: "label" }),
              fieldGroup({
                name: "badges",
                component: "card",
                repeatable: true,
                access: { update: notTheWriter },
              }),
            ],
          }),
          defineFieldGroup({
            slug: "stand",
            fields: [
              fieldGroup({ name: "lead", components: ["gem", "pearl"] }),
            ],
          }),
          defineFieldGroup({
            slug: "shelf",
            fields: [
              fieldGroup({
                name: "items",
                component: "card",
                repeatable: true,
              }),
            ],
          }),
          defineFieldGroup({
            slug: "locker",
            fields: [
              fieldGroup({
                name: "items",
                component: "card",
                repeatable: true,
                access: { update: ({ id }) => typeof id === "string" },
              }),
            ],
          }),
          defineFieldGroup({
            slug: "drawer",
            fields: [
              fieldGroup({
                name: "items",
                component: "card",
                repeatable: true,
                access: {
                  update: ({ data }) =>
                    ((data as { items?: unknown[] } | undefined)?.items
                      ?.length ?? 0) > 1,
                },
              }),
            ],
          }),
          defineFieldGroup({
            slug: "tile",
            fields: [
              text({ name: "words" }),
              text({ name: "secret", access: { create: notTheWriter } }),
            ],
          }),
          defineFieldGroup({
            slug: "badge",
            fields: [
              text({ name: "words" }),
              text({ name: "secret", access: { create: notTheWriter } }),
            ],
          }),
        ],
        collections: [
          defineCollection({
            slug: "paired_pages",
            status: true,
            versions: { drafts: true },
            fields: fields(),
          }),
        ],
        singles: Array.from({ length: 24 }, (_, i) =>
          defineSingle({
            slug: `paired_home_${String(i + 1)}`,
            status: true,
            versions: { drafts: true },
            fields: fields(),
          })
        ),
      });
      for (const person of [WRITER, MAKER]) await superAdminUser(t, person);
    }, 120_000);

    afterAll(async () => {
      await t?.destroy();
    });

    /** A published document of `entity` holding `content`, made by the maker. */
    async function made(entity: (typeof ENTITIES)[number], content: Doc) {
      const maker = await documentRequests(t, MAKER);
      if (entity === "Single") {
        const path = `singles/paired_home_${String(++singles)}`;
        await maker.ok(
          maker.save(path, "en", {
            title: "one",
            ...content,
            status: "published",
          })
        );
        return path;
      }
      const created = await maker.ok(
        maker.send("POST", "collections/paired_pages/entries", {
          title: "one",
          ...content,
          status: "published",
        })
      );
      return `collections/paired_pages/entries/${String(created.id)}`;
    }

    const live = async (path: string, field: string) =>
      (await (await documentRequests(t, MAKER)).read(path, "en"))[
        field
      ] as Doc[];

    describe.each(ENTITIES)("%s", entity => {
      it("refuses a held repeater resend with its ids stripped beside protected rows, and nothing slides", async () => {
        const path = await made(entity, {
          lines: [
            { words: "a", mark: "A" },
            { words: "b", mark: "B" },
          ],
        });
        const before = await live(path, "lines");
        const writer = await documentRequests(t, WRITER);
        const read = await writer.read(path, "en", "&draft=1");
        const answer = await writer.save(path, "en", {
          title: "two",
          lines: [
            { words: "new" },
            ...(read.lines as Doc[]).map(({ id: _id, ...row }) => row),
          ],
        });
        expect(answer.status, JSON.stringify(answer.json)).toBe(400);
        expect(JSON.stringify(answer.json)).toContain("ROW_ID_REQUIRED");
        // Nothing held: a publish by the maker puts nothing new live, and no value moves.
        const maker = await documentRequests(t, MAKER);
        await maker.ok(maker.save(path, "en", { status: "published" }));
        expect(await live(path, "lines")).toEqual(before);
      });

      it("judges a row the writer adds without an id as theirs: a fraction in a whole-number field is refused", async () => {
        const path = await made(entity, { lines: [{ words: "a", mark: "A" }] });
        const writer = await documentRequests(t, WRITER);
        const read = (await writer.read(path, "en", "&draft=1")).lines as Doc[];
        const answer = await writer.save(path, "en", {
          title: "two",
          lines: [read[0], { words: "new", pieces: 1.5 }],
          status: "published",
        });
        expect(answer.status, JSON.stringify(answer.json)).toBe(400);
        expect(JSON.stringify(answer.json)).toContain("whole number");
      });

      it("keeps each inner row's value by id when the outer rows are swapped", async () => {
        const path = await made(entity, {
          sections: [
            { words: "o1", items: [{ words: "i1", secret: "s1" }] },
            { words: "o2", items: [{ words: "i2", secret: "s2" }] },
          ],
        });
        const before = (
          await (await documentRequests(t, MAKER)).read(path, "en")
        ).sections as Doc[];
        const writer = await documentRequests(t, WRITER);
        const read = (await writer.read(path, "en", "&draft=1"))
          .sections as Doc[];
        const answer = await writer.save(path, "en", {
          title: "two",
          sections: [read[1], read[0]],
          status: "published",
        });
        expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
        const after = (
          await (await documentRequests(t, MAKER)).read(path, "en")
        ).sections as Doc[];
        expect(after.map(row => row.id)).toEqual([before[1].id, before[0].id]);
        expect(after.map(row => (row.items as Doc[])[0].secret)).toEqual([
          "s2",
          "s1",
        ]);
      });

      it("keeps the only protected instance removed and adds the new one the editor sends", async () => {
        const path = await made(entity, {
          cards: [{ words: "old", secret: "s" }],
        });
        const [old] = await live(path, "cards");
        const writer = await documentRequests(t, WRITER);
        const answer = await writer.save(path, "en", {
          title: "two",
          // The editor gives a new instance an id of its own when it adds it.
          cards: [{ id: randomUUID(), words: "new" }],
          status: "published",
        });
        expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
        const after = await live(path, "cards");
        expect(after).toContainEqual(
          expect.objectContaining({ id: old.id, secret: "s" })
        );
        expect(after.filter(row => row.words === "new")).toHaveLength(1);
      });

      it("publishes a field's one instance sent without its id as the stored one, its protected value kept", async () => {
        const path = await made(entity, {
          lead: [{ _componentType: "gem", words: "old", secret: "s" }],
        });
        const [stored] = await live(path, "lead");
        const writer = await documentRequests(t, WRITER);
        const { id: _id, ...read } = one(
          (await writer.read(path, "en", "&draft=1")).lead
        ) as Doc;
        // Saved as published: the payload laid over the held change and judged as its publish.
        const answer = await writer.save(path, "en", {
          lead: [{ ...read, words: "new" }],
          status: "published",
        });
        expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
        const after = await live(path, "lead");
        expect(after).toHaveLength(1);
        expect(after[0]).toMatchObject({
          id: stored.id,
          secret: "s",
          words: "new",
        });
      });

      it("saves the rest of a save whose field-group list, sent without ids, the entity's rules keep from its writer", async () => {
        const path = await made(entity, {
          badges: [{ words: "x", secret: "s" }],
        });
        const before = await live(path, "badges");
        const writer = await documentRequests(t, WRITER);
        const read = (await writer.read(path, "en", "&draft=1"))
          .badges as Doc[];
        const answer = await writer.save(path, "en", {
          title: "two",
          badges: read.map(({ id: _id, ...row }) => row),
          status: "published",
        });
        expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
        const after = await (await documentRequests(t, MAKER)).read(path, "en");
        expect(after.title).toBe("two");
        expect(after.badges).toEqual(before);
      });

      // The rules strip every row's own `id`; the rows the restoration put back are its own, and
      // every other row is the writer's, so a new row's fraction is theirs and judged, however it
      // names itself: without an id, under a new id of its own, or repeating a stored one.
      it.each([
        ["without an id", { quantity: 2.5 }],
        ["under an id of its own", { id: "c", quantity: 2.5 }],
        ["repeating a stored id", { id: "a", quantity: 2.5 }],
      ])(
        "judges a row added %s beside rows whose protected own ids the rules strip: a fraction is refused",
        async (_, added) => {
          const path = await made(entity, {
            codes: [
              { id: "a", quantity: 1 },
              { id: "b", quantity: 1 },
            ],
          });
          const writer = await documentRequests(t, WRITER);
          const answer = await writer.save(path, "en", {
            title: "two",
            codes: [{ id: "a", quantity: 1 }, added],
            status: "published",
          });
          expect(answer.status, JSON.stringify(answer.json)).toBe(400);
          expect(JSON.stringify(answer.json)).toContain("whole number");
        }
      );

      it("holds a row added under an id of its own beside rows whose protected own ids the rules strip", async () => {
        const path = await made(entity, {
          codes: [
            { id: "a", quantity: 1 },
            { id: "b", quantity: 1 },
          ],
        });
        const writer = await documentRequests(t, WRITER);
        await writer.ok(
          writer.save(path, "en", {
            title: "two",
            codes: [
              { id: "a", quantity: 1 },
              { id: "c", quantity: 2 },
            ],
          })
        );
        const held = (await writer.read(path, "en", "&draft=1")).codes as Doc[];
        expect(held.map(row => row.quantity)).toContain(2);
      });

      it("keeps a value its writer may not change once the row is private, though the rules strip the row's own id", async () => {
        const path = await made(entity, {
          notes: [{ id: "a", kind: "public", secret: "S" }],
        });
        const writer = await documentRequests(t, WRITER);
        const answer = await writer.save(path, "en", {
          title: "two",
          notes: [{ id: "a", kind: "private" }],
          status: "published",
        });
        expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
        expect(await live(path, "notes")).toEqual([
          expect.objectContaining({ id: "a", kind: "private", secret: "S" }),
        ]);
      });

      it.each(["box", "stand"])(
        "saves a field's one instance sent without its id as the stored one, inside %s",
        async holder => {
          const path = await made(entity, {
            [holder]: {
              lead: [{ _componentType: "gem", words: "old", secret: "s" }],
            },
          });
          const before = (
            await (await documentRequests(t, MAKER)).read(path, "en")
          )[holder] as Doc;
          // A read gives the one instance in a list of one, or by itself.
          const stored = one(before.lead) as Doc;
          const writer = await documentRequests(t, WRITER);
          const answer = await writer.save(path, "en", {
            title: "two",
            [holder]: {
              ...before,
              lead: [{ _componentType: "gem", words: "new" }],
            },
            status: "published",
          });
          expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
          const after = (
            await (await documentRequests(t, MAKER)).read(path, "en")
          )[holder] as Doc;
          expect([after.lead].flat()).toHaveLength(1);
          expect(one(after.lead)).toEqual(
            expect.objectContaining({
              id: stored.id,
              secret: "s",
              words: "new",
            })
          );
        }
      );

      it("refuses a copy of an instance sent under a repeat of its id, which takes nothing of the stored one", async () => {
        const path = await made(entity, {
          decks: [{ label: "one", badges: [{ words: "b", secret: "S" }] }],
        });
        const before = await live(path, "decks");
        const writer = await documentRequests(t, WRITER);
        const [deck] = (await writer.read(path, "en", "&draft=1"))
          .decks as Doc[];
        const answer = await writer.save(path, "en", {
          title: "two",
          decks: [deck, { ...deck, label: "copy", badges: [] }],
          status: "published",
        });
        // One id names one instance: the repeat is refused before any instance pairs.
        expect(answer.status, JSON.stringify(answer.json)).toBe(400);
        expect(JSON.stringify(answer.json)).toContain("ROW_ID_REPEATED");
        expect(await live(path, "decks")).toEqual(before);
      });

      it("saves the rest where an instance's own rule keeps a list of it, sent without ids, from the writer", async () => {
        const path = await made(entity, {
          vaults: [{ label: "one", badges: [{ words: "b", secret: "S" }] }],
        });
        const before = await live(path, "vaults");
        const writer = await documentRequests(t, WRITER);
        const [vault] = (await writer.read(path, "en", "&draft=1"))
          .vaults as Doc[];
        const answer = await writer.save(path, "en", {
          title: "two",
          vaults: [
            {
              ...vault,
              label: "edited",
              badges: (vault.badges as Doc[]).map(({ id: _id, ...row }) => row),
            },
          ],
          status: "published",
        });
        expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
        const [after] = await live(path, "vaults");
        expect(after.label).toBe("edited");
        expect(after.badges).toEqual(before[0]?.badges);
      });

      it("refuses a list resent without ids whose new instances would land blank, its rule judged as the document is written", async () => {
        // Sent, the cards list is empty, so the rule keeps the tiles from the writer and the create
        // rules' guard would stand aside; written, the protected card is put back and the rule
        // lets the tiles change, so the copy would land without the value only the maker may set.
        // The guard asks the rule of the document as written, as the save does: refused.
        const path = await made(entity, {
          cards: [{ words: "c", secret: "s" }],
          tiles: [{ words: "t", secret: "S" }],
        });
        const writer = await documentRequests(t, WRITER);
        const read = await writer.read(path, "en", "&draft=1");
        const answer = await writer.save(path, "en", {
          title: "two",
          cards: [],
          tiles: (read.tiles as Doc[]).map(({ id: _id, ...row }) => row),
          status: "published",
        });
        expect(answer.status, JSON.stringify(answer.json)).toBe(400);
        expect(JSON.stringify(answer.json)).toContain("values you can't set");
        expect(await live(path, "tiles")).toEqual([
          expect.objectContaining({ words: "t", secret: "S" }),
        ]);
      });

      it("refuses a field group's own list resent without ids beside a protected stored instance", async () => {
        const path = await made(entity, {
          shelf: { items: [{ words: "x", secret: "s" }] },
        });
        const writer = await documentRequests(t, WRITER);
        const read = (await writer.read(path, "en", "&draft=1")).shelf as Doc;
        const answer = await writer.save(path, "en", {
          title: "two",
          shelf: {
            ...read,
            items: (read.items as Doc[]).map(({ id: _id, ...row }) => row),
          },
          status: "published",
        });
        expect(answer.status, JSON.stringify(answer.json)).toBe(400);
        expect(JSON.stringify(answer.json)).toContain("ROW_ID_REQUIRED");
        const after = (
          await (await documentRequests(t, MAKER)).read(path, "en")
        ).shelf as Doc;
        expect(after.items).toHaveLength(1);
      });

      it("refuses the same where the instance is sent without its id and its list's rule reads the id", async () => {
        // A field's one instance is the stored one whatever id it is sent with: its rules are told
        // the stored id, as the save tells them, so the list is written and refused for its ids.
        const path = await made(entity, {
          locker: { items: [{ words: "x", secret: "s" }] },
        });
        const writer = await documentRequests(t, WRITER);
        const { id: _id, ...read } = (await writer.read(path, "en", "&draft=1"))
          .locker as Doc;
        const answer = await writer.save(path, "en", {
          title: "two",
          locker: {
            ...read,
            items: (read.items as Doc[]).map(({ id: _row, ...row }) => row),
          },
          status: "published",
        });
        expect(answer.status, JSON.stringify(answer.json)).toBe(400);
        expect(JSON.stringify(answer.json)).toContain("ROW_ID_REQUIRED");
        const after = (
          await (await documentRequests(t, MAKER)).read(path, "en")
        ).locker as Doc;
        expect(after.items).toHaveLength(1);
      });

      it("refuses the same where the list's rule reads what the list holds, judged as it is written", async () => {
        // Sent, the list holds one instance, which the rule refuses; written, it holds the stored
        // instance put back beside it, which the rule allows. The id guard asks the rule of the list
        // as written, as the save does, so the two never part: refused for the missing ids.
        const path = await made(entity, {
          drawer: { items: [{ words: "x", secret: "s" }] },
        });
        const writer = await documentRequests(t, WRITER);
        const read = (await writer.read(path, "en", "&draft=1")).drawer as Doc;
        const answer = await writer.save(path, "en", {
          title: "two",
          drawer: {
            ...read,
            items: (read.items as Doc[]).map(({ id: _row, ...row }) => row),
          },
          status: "published",
        });
        expect(answer.status, JSON.stringify(answer.json)).toBe(400);
        expect(JSON.stringify(answer.json)).toContain("ROW_ID_REQUIRED");
        const after = (
          await (await documentRequests(t, MAKER)).read(path, "en")
        ).drawer as Doc;
        expect(after.items).toHaveLength(1);
      });
    });

    /** The newest recorded version of an entry, with each row of `field` stripped of its id. */
    async function versionWithoutRowIds(entryId: string, field: string) {
      const ref = {
        scopeKind: "collection" as const,
        scopeSlug: "paired_pages",
        entryId,
      };
      const repository = new VersionsRepository(
        t.adapter as unknown as VersionsDbApi
      );
      const maker = await documentRequests(t, MAKER);
      const { json } = await maker.send(
        "GET",
        `collections/paired_pages/entries/${entryId}/versions?limit=50`
      );
      const versionNo = Math.max(
        ...((json.items ?? json.data) as Doc[])
          .map(version => Number(version.versionNo))
          .filter(Number.isFinite)
      );
      const row = await repository.findByVersionNo(ref, versionNo);
      const snapshot = row?.snapshot as Doc;
      const rows = snapshot[field] as Doc[];
      const { nextlyVersions } = versionsTables(t.adapter.dialect);
      const db = t.adapter.getDrizzle() as unknown as {
        update: (table: unknown) => {
          set: (values: unknown) => {
            where: (condition: unknown) => Promise<unknown>;
          };
        };
      };
      // As a version saved before rows were given ids holds them.
      await db
        .update(nextlyVersions)
        .set({
          snapshot: {
            ...snapshot,
            [field]: rows.map(({ id: _id, ...rest }) => rest),
          },
        })
        .where(
          and(
            eq(nextlyVersions.scopeSlug, ref.scopeSlug),
            eq(nextlyVersions.entryId, entryId),
            eq(nextlyVersions.versionNo, versionNo)
          )
        );
      return versionNo;
    }

    it("restores an entry's version whose rows carry no ids, beside a row its writer may not change", async () => {
      const path = await made("entry", { lines: [{ words: "a", mark: "A" }] });
      const entryId = path.split("/").pop() as string;
      const versionNo = await versionWithoutRowIds(entryId, "lines");
      // The fixture holds: the version's rows carry no ids now.
      const version = await (
        await documentRequests(t, MAKER)
      ).ok(
        (await documentRequests(t, MAKER)).send(
          "GET",
          `${path}/versions/${String(versionNo)}`
        )
      );
      expect(
        ((version.snapshot as Doc).lines as Doc[]).map(row => row.id)
      ).toEqual([undefined]);
      const writer = await documentRequests(t, WRITER);
      const answer = await writer.send(
        "POST",
        `${path}/versions/${String(versionNo)}/restore`,
        { _overwrite: true }
      );
      expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
      expect(await live(path, "lines")).toContainEqual(
        expect.objectContaining({ mark: "A" })
      );
    });
  });
});
