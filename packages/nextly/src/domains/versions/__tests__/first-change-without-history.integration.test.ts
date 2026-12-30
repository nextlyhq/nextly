/**
 * The first change to a document that was live before it kept any version: a
 * draft is saved over it and published, as over any other.
 *
 * A pending change is judged at its publish against the version it began from,
 * so a shared value somebody else published meanwhile is never put back. A
 * document whose collection or Single began to keep versions after it was
 * written has none: the save that begins the change records it as it is live
 * first, and the change is judged against that. Asked of an entry and of a
 * Single alike, with one language and with two, on every dialect, on the
 * storage every installation runs.
 *
 * What separates a correct build from a plausible broken one: one that finds
 * no version compares the change with live and refuses the editor's own edit;
 * one that skips the comparison lets a real change by somebody else be put
 * back; one that records the live document after the save records the edit.
 *
 * @module domains/versions/__tests__/first-change-without-history.integration.test
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { userWhoMay } from "../../../__tests__/fixtures/permission-holders";
import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import {
  defineCollection,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  number,
  password,
  relationship,
  text,
} from "../../../config";
import { untilSomeoneWaitsOnALock } from "../../../plugins/lock-wait";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../../plugins/test-nextly";

perLanguageStorageSuite();

type Doc = Record<string, unknown>;

/** One document type for each question, since each needs a history of its own. */
const TYPES = [
  "own",
  "twice",
  "kept",
  "others",
  "restored",
  "racing",
  "quiet",
  "loud",
  "loud-bare",
  "moved",
  "hidden",
  "moving",
] as const;

/**
 * Types that hold no draft over a live document, so a save and a restore write
 * it at once: a reachable password turns drafts off, and so do versions off.
 */
const DIRECT = { recorded: { drafts: true }, unversioned: false } as const;

const fields = () => [
  text({ name: "title" }),
  // Shared by every language, as the group's `word` is.
  number({ name: "total" }),
  // Nobody reads it through a request.
  text({ name: "secret", localized: false, access: { read: () => false } }),
  relationship({
    name: "links",
    relationTo: "targets",
    hasMany: true,
    localized: false,
  }),
  fieldGroup({ name: "card", component: "card" }),
  fieldGroup({ name: "cards", component: "card", repeatable: true }),
];

const CASES = (["entry", "Single"] as const).flatMap(kind =>
  [["en"], ["en", "de"]].map(locales => ({
    kind,
    locales,
    name: `${kind}, ${locales.length === 1 ? "one language" : "two languages"}`,
  }))
);

const parsed = (value: unknown): Doc =>
  (typeof value === "string" ? JSON.parse(value) : value) as Doc;

/** A group value's own content, without the ids and types its rows are given. */
const cardOf = (value: unknown): Doc => {
  const card = (Array.isArray(value) ? value[0] : value) as Doc | undefined;
  return { word: card?.word, line: card?.line };
};

describe.each(getConfiguredTestDialects())(
  "the first change over a document without versions (%s)",
  dialect => {
    describe.each(CASES)("$name", ({ kind, locales }) => {
      let t: TestNextly;
      let target = "";

      beforeAll(async () => {
        const options = {
          localized: true,
          status: true,
          versions: { drafts: true, maxPerDoc: 1 },
        };
        const types = [
          ...TYPES.map(slug => ({ slug, ...options, fields: fields() })),
          ...Object.entries(DIRECT).map(([slug, versions]) => ({
            slug,
            ...options,
            versions,
            fields: [...fields(), password({ name: "code", localized: false })],
          })),
        ];
        t = await createTestNextly({
          dialect,
          localization: { locales, defaultLocale: "en" },
          fieldGroups: [
            defineFieldGroup({
              slug: "card",
              localized: true,
              fields: [
                text({ name: "word", localized: false }),
                text({ name: "line" }),
              ],
            }),
          ],
          collections: [
            defineCollection({
              slug: "targets",
              fields: [text({ name: "title" })],
            }),
            ...(kind === "entry"
              ? types.map(type => defineCollection({ ...type }))
              : []),
          ],
          singles:
            kind === "Single"
              ? types.map(type => defineSingle({ ...type }))
              : [],
        });
        await userWhoMay(t, "reader", "read", ["hidden"]);
        const made = (await t.nextly.create({
          collection: "targets",
          data: { title: "Target" },
          overrideAccess: true,
        } as never)) as unknown as { item?: Doc } & Doc;
        target = String((made.item ?? made).id);
      }, 180_000);

      afterAll(() => t?.destroy());

      /** The document of `slug`, as an address the calls below take. */
      type Ref = { slug: string; id: string };

      const save = (ref: Ref, data: Doc, locale = "en") =>
        kind === "entry"
          ? t.nextly.update({
              collection: ref.slug,
              id: ref.id,
              data: { ...data, _overwrite: true },
              locale,
              overrideAccess: true,
            } as never)
          : t.nextly.updateSingle({
              slug: ref.slug,
              data: { ...data, _overwrite: true },
              locale,
              overrideAccess: true,
            } as never);

      /** The document as a visitor gets it, or as its editor does (`draft`). */
      const read = async (ref: Ref, locale = "en", draft = false) =>
        (kind === "entry"
          ? await t.nextly.findByID({
              collection: ref.slug,
              id: ref.id,
              depth: 0,
              locale,
              overrideAccess: true,
              ...(draft ? { draft: true, status: "all" } : {}),
            } as never)
          : await t.nextly.findSingle({
              slug: ref.slug,
              depth: 0,
              locale,
              overrideAccess: true,
              ...(draft ? { draft: true } : {}),
            } as never)) as Doc;

      const addressOf = (ref: Ref) =>
        kind === "entry"
          ? { collection: ref.slug, id: ref.id }
          : { single: ref.slug };

      const restore = (ref: Ref, versionNo: number) =>
        t.nextly.versions.restore({
          ...addressOf(ref),
          versionNo,
          overrideAccess: true,
          _overwrite: true,
        } as never);

      const rowsOf = async (table: string, ref: Ref) =>
        t.adapter.select<Doc>(table, {
          where: {
            and: [{ column: "scopeSlug", op: "=", value: ref.slug }],
          },
        });

      /** The kept versions, oldest first. */
      const versionsOf = async (ref: Ref) =>
        (await rowsOf("nextly_versions", ref))
          .filter(row => row.versionNo !== null)
          .sort((a, b) => Number(a.versionNo) - Number(b.versionNo));

      /**
       * The versions that record the live document for a change to begin
       * over: the only ones that say they changed no part of it.
       */
      const asLiveOf = async (ref: Ref) =>
        (await versionsOf(ref)).filter(
          row =>
            JSON.stringify(parsed(row.changedLocales)) === "[]" &&
            !Number(row.sharedChanged)
        );

      /** Live in every language, its history kept or, as before versions were, not. */
      async function live(
        slug: string,
        history = false,
        status = "published"
      ): Promise<Ref> {
        const content = {
          title: "en title",
          total: 10,
          ...(slug in DIRECT ? { code: "correct horse battery" } : {}),
          secret: "unread",
          links: [target],
          card: { word: "Old", line: "en line" },
          cards: [{ word: "One", line: "en one" }],
          status,
        };
        let ref: Ref = { slug, id: "" };
        if (kind === "entry") {
          const made = (await t.nextly.create({
            collection: slug,
            data: content,
            locale: "en",
            overrideAccess: true,
          } as never)) as unknown as { item?: Doc } & Doc;
          ref = { slug, id: String((made.item ?? made).id) };
        } else {
          await save(ref, content);
        }
        if (locales.includes("de")) {
          await save(
            ref,
            {
              title: "de title",
              card: { line: "de line" },
              status,
            },
            "de"
          );
        }
        if (kind === "Single") {
          ref = { slug, id: String((await read(ref, "en", true)).id) };
        }
        if (!history) {
          for (const table of ["nextly_version_pins", "nextly_versions"]) {
            await t.adapter.delete(table, {
              and: [{ column: "scopeSlug", op: "=", value: slug }],
            });
          }
          expect(await versionsOf(ref)).toEqual([]);
        }
        return ref;
      }

      it("is saved as a draft and published, the editor's own edit of a shared value included", async () => {
        const ref = await live("own");

        await save(ref, {
          total: 11,
          card: { word: "New" },
          cards: [
            { word: "One", line: "en one" },
            { word: "Two", line: "en two" },
          ],
        });
        // Held: visitors still get what was live.
        expect(cardOf((await read(ref)).card).word).toBe("Old");
        await save(ref, { status: "published" });

        const now = await read(ref);
        expect(now.total).toBe(11);
        expect(cardOf(now.card)).toEqual({ word: "New", line: "en line" });
        expect((now.cards as Doc[]).map(card => card.word)).toEqual([
          "One",
          "Two",
        ]);
      });

      it("is recorded once, before the save's own version, whole, by nobody, and kept past the cap until the change is published", async () => {
        const ref = await live("twice");
        // Written an hour ago, so its time can't be taken for the draft's.
        await t.adapter.update(
          kind === "entry" ? `dc_${ref.slug}` : `single_${ref.slug}`,
          { updated_at: new Date(Date.now() - 3_600_000) },
          { and: [{ column: "id", op: "=", value: ref.id }] }
        );
        const before = await read(ref);

        await save(ref, { card: { word: "New" } });
        await save(ref, { card: { word: "Newer" } });
        await save(ref, { total: 12 });

        const [first, ...later] = await versionsOf(ref);
        // One, past a history that keeps one version, and the oldest.
        expect((await asLiveOf(ref)).map(row => row.versionNo)).toEqual([
          first?.versionNo,
        ]);
        expect(later.length).toBeGreaterThan(0);
        expect(first).toMatchObject({
          label: null,
          status: "published",
          locale: "en",
          createdBy: null,
        });
        // Dated when the live content was written, not when the draft was. To
        // the second, the least a dialect keeps.
        const seconds = (value: unknown) =>
          Math.floor(new Date(value as string).getTime() / 1000);
        expect(
          Math.abs(seconds(first?.createdAt) - seconds(before.updatedAt))
        ).toBeLessThanOrEqual(1);
        const held = parsed(first?.snapshot);
        expect(held).toMatchObject({
          title: before.title,
          total: 10,
          status: "published",
        });
        expect(cardOf(held.card)).toEqual({ word: "Old", line: "en line" });
        expect((held.cards as Doc[]).map(cardOf)).toEqual([
          { word: "One", line: "en one" },
        ]);
        expect(JSON.stringify(held.links)).toContain(target);

        await save(ref, { status: "published" });
        expect(cardOf((await read(ref)).card).word).toBe("Newer");
        // Published, the change needs it no longer: the cap of one removes it
        // with the next save.
        await save(ref, { total: 13 });
        expect(await asLiveOf(ref)).toEqual([]);
      });

      it("is not recorded where a kept version already holds what is live", async () => {
        const ref = await live("kept", true);

        await save(ref, { card: { word: "New" } });

        expect(await asLiveOf(ref)).toEqual([]);
        await save(ref, { status: "published" });
        expect(cardOf((await read(ref)).card).word).toBe("New");
      });

      it("moves the document's counter once, and leaves its times, its visitors' answer and who published it alone", async () => {
        const ref = await live("quiet");
        const table =
          kind === "entry" ? `dc_${ref.slug}` : `single_${ref.slug}`;
        const row = async () =>
          (
            await t.adapter.select<Doc>(table, {
              where: { and: [{ column: "id", op: "=", value: ref.id }] },
            })
          )[0];
        const published = async () =>
          (
            await t.adapter.select<Doc>("nextly_events", {
              where: {
                and: [{ column: "type", op: "LIKE", value: "%published%" }],
              },
            })
          ).length;
        const [rowBefore, answerBefore, eventsBefore] = [
          await row(),
          await read(ref),
          await published(),
        ];

        await save(ref, { card: { word: "New" } });

        expect(await asLiveOf(ref)).toHaveLength(1);
        const rowAfter = await row();
        const changed = Object.keys(rowAfter ?? {}).filter(
          key =>
            JSON.stringify(rowAfter?.[key]) !== JSON.stringify(rowBefore?.[key])
        );
        // The counter and who moved it last, as for any held save.
        expect(
          changed.filter(key => !/revision|changed|_rev/i.test(key))
        ).toEqual([]);
        const { _rev: _before, ...shownBefore } = answerBefore;
        const { _rev: _after, ...shownAfter } = await read(ref);
        expect(shownAfter).toEqual(shownBefore);
        expect(await published()).toBe(eventsBefore);
      });

      it("tells receivers what a first change over a kept history tells them, and no more", async () => {
        const told = async (ref: Ref) => {
          const all = () =>
            t.adapter.select<{ id: string; type: string }>("nextly_events");
          const known = new Set((await all()).map(event => event.id));
          await save(ref, { card: { word: "New" } });
          return (await all())
            .filter(event => !known.has(event.id))
            .map(event => event.type)
            .sort();
        };

        const over = await told(await live("loud", true));

        // A delivery is only ever made from one of these events.
        expect(await told(await live("loud-bare"))).toEqual(over);
      });

      it("is recorded where the live content was changed outside Nextly, after the versions there are", async () => {
        const ref = await live("moved", true);
        const known = (await versionsOf(ref)).length;
        // As after a change made straight in the database: no kept version
        // holds the shared word that is live, and the live row is the older.
        for (const version of await versionsOf(ref)) {
          const snapshot = parsed(version.snapshot);
          await t.adapter.update(
            "nextly_versions",
            {
              snapshot: JSON.stringify({
                ...snapshot,
                card: { ...(snapshot.card as Doc), word: "Before" },
              }),
            },
            { and: [{ column: "id", op: "=", value: version.id as string }] }
          );
        }
        await t.adapter.update(
          kind === "entry" ? `dc_${ref.slug}` : `single_${ref.slug}`,
          { updated_at: new Date(Date.now() - 3_600_000) },
          { and: [{ column: "id", op: "=", value: ref.id }] }
        );
        expect(cardOf((await read(ref)).card).word).toBe("Old");

        await save(ref, { card: { word: "New" } });
        await save(ref, { total: 12 });

        const [asLive, ...more] = await asLiveOf(ref);
        expect(more).toEqual([]);
        expect(known).toBeGreaterThan(0);
        expect(cardOf(parsed(asLive?.snapshot).card).word).toBe("Old");
        // The history lists by time and pages by number: both one order.
        const listed = (
          (await t.nextly.versions.list({
            ...addressOf(ref),
            overrideAccess: true,
          } as never)) as { items: Doc[] }
        ).items
          .map(version => Number(version.versionNo))
          .filter(versionNo => versionNo > 0);
        expect(listed).toEqual([...listed].sort((a, b) => b - a));
        expect(listed).toContain(Number(asLive?.versionNo));

        await save(ref, { status: "published" });
        expect(cardOf((await read(ref)).card).word).toBe("New");
      });

      it("keeps from a reader what the field rules keep from them", async () => {
        const ref = await live("hidden");
        await save(ref, { card: { word: "New" } });
        const [asLive] = await asLiveOf(ref);

        const shown = (await t.nextly.versions.get({
          ...addressOf(ref),
          versionNo: Number(asLive?.versionNo),
          overrideAccess: false,
          user: { id: "reader" },
        } as never)) as unknown as Doc;

        expect(cardOf(parsed(shown.snapshot).card).word).toBe("Old");
        expect(JSON.stringify(shown)).not.toContain("unread");
      });

      it("is not needed where no draft is held: with versions off, a change goes live at once", async () => {
        const ref = await live("unversioned");

        await save(ref, { card: { word: "New" } });
        await save(ref, { status: "published" });

        expect(cardOf((await read(ref)).card).word).toBe("New");
        expect(await versionsOf(ref)).toEqual([]);
      });

      it("leaves what a restore sets aside as it was: the whole live document, named so", async () => {
        // Never published: a restore over a live document is held instead.
        const ref = await live("recorded", true, "draft");
        const [source] = await versionsOf(ref);
        await save(ref, {
          title: "en second",
          total: 20,
          card: { word: "Second", line: "en second" },
        });
        // Nothing kept holds what is live, so the restore must set it aside.
        for (const version of (await versionsOf(ref)).slice(1)) {
          await t.adapter.delete("nextly_versions", {
            and: [{ column: "id", op: "=", value: version.id as string }],
          });
        }

        await restore(ref, Number(source?.versionNo));

        const aside = (await versionsOf(ref)).find(
          version => version.label === "Before restore"
        );
        expect(aside).toMatchObject({ status: "draft", locale: "en" });
        const held = parsed(aside?.snapshot);
        expect(held).toMatchObject({
          id: ref.id,
          title: "en second",
          total: 20,
          secret: "unread",
          status: "draft",
        });
        expect(cardOf(held.card)).toEqual({
          word: "Second",
          line: "en second",
        });
        expect((held.cards as Doc[]).map(cardOf)).toEqual([
          { word: "One", line: "en one" },
        ]);
        expect(JSON.stringify(held.links)).toContain(target);
        for (const kept of ["code", "created_by", "createdBy", "updated_at"]) {
          expect(held).not.toHaveProperty(kept);
        }
        expect((await read(ref, "en", true)).title).toBe("en title");
      });

      it("still refuses a change whose live shared value has moved since it began", async () => {
        const ref = await live("moving");
        await save(ref, { card: { word: "New" } });
        // What the change began from held another word than the one live now:
        // the live one has moved, whoever moved it.
        const [began] = await asLiveOf(ref);
        const snapshot = parsed(began?.snapshot);
        await t.adapter.update(
          "nextly_versions",
          {
            snapshot: JSON.stringify({
              ...snapshot,
              card: { ...(snapshot.card as Doc), word: "Before" },
            }),
          },
          { and: [{ column: "id", op: "=", value: began?.id as string }] }
        );

        await expect(
          (async () => save(ref, { status: "published" }))()
        ).rejects.toMatchObject({
          publicData: { reason: "shared-fields-out-of-date", fields: ["card"] },
        });

        expect(cardOf((await read(ref)).card).word).toBe("Old");
      });

      it("gives the live content back when that version is restored", async () => {
        const ref = await live("restored");
        const before = await read(ref);
        await save(ref, { total: 11, card: { word: "New", line: "en new" } });
        const [asLive] = await asLiveOf(ref);

        await restore(ref, Number(asLive?.versionNo));

        const draft = await read(ref, "en", true);
        expect(draft.title).toBe(before.title);
        expect(draft.total).toBe(10);
        expect(cardOf(draft.card)).toEqual(cardOf(before.card));
        expect((draft.cards as Doc[]).map(cardOf)).toEqual(
          (before.cards as Doc[]).map(cardOf)
        );
        expect(draft.links).toEqual(before.links);
      });

      if (locales.length === 2) {
        it("keeps the shared word another language published meanwhile, beside its own text", async () => {
          const ref = await live("others");
          await save(ref, { card: { line: "en edited" } }, "en");
          // Another editor publishes the group's shared word in German.
          await save(ref, { card: { word: "German" } }, "de");
          await save(ref, { status: "published" }, "de");
          expect(cardOf((await read(ref, "de")).card)).toEqual({
            word: "German",
            line: "de line",
          });

          await save(ref, { status: "published" }, "en");

          expect(cardOf((await read(ref, "en")).card)).toEqual({
            word: "German",
            line: "en edited",
          });
          expect(cardOf((await read(ref, "de")).card)).toEqual({
            word: "German",
            line: "de line",
          });
        });

        it.skipIf(dialect === "sqlite")(
          "is recorded once when two editors begin at the same moment",
          async () => {
            const ref = await live("racing");
            const table =
              kind === "entry" ? `dc_${ref.slug}` : `single_${ref.slug}`;
            let release = (): void => {};
            const held = new Promise<void>(resolve => {
              release = resolve;
            });
            let locked = (): void => {};
            const lockTaken = new Promise<void>(resolve => {
              locked = resolve;
            });
            // Both saves wait for the document's row, and then go one by one.
            const holding = t.adapter.transaction(async tx => {
              await tx.lockRow(table, ref.id);
              locked();
              await held;
            });
            try {
              await lockTaken;
              const saves = [
                save(ref, { card: { word: "English" } }, "en"),
                save(ref, { card: { word: "German" } }, "de"),
              ];
              await untilSomeoneWaitsOnALock(t);
              release();
              await holding;
              await Promise.all(saves);
            } finally {
              release();
              await holding.catch(() => {});
            }

            expect(await asLiveOf(ref)).toHaveLength(1);
          }
        );
      }
    });
  }
);
