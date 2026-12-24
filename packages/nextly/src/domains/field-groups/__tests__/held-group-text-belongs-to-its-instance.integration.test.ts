/**
 * A language's held text of a field holding one field group instance is kept by the id of the
 * instance it was written for, as a list row's text is, so it is laid on that instance alone.
 *
 * Kept by part, a held change's structure is the shared part's and each language's text its own.
 * A one-instance field's text was kept by field name, so a publish laid it on whatever instance the
 * shared part held: text written for an instance the shared part has since put another in place of
 * landed on the new one, or a language's text for the new one was lost. Keyed by instance:
 * - a language's text for an instance put in another's place stays the language's, laid on nothing,
 *   until it publishes or discards, and is laid again should that instance come back under its id;
 * - an instance held with no id is named before the split, from the held document, so its text has
 *   a key: the stored one's where it is that instance, a new one where it is put in its place;
 * - a draft held before the keying (by field name) is read as it was: laid on the instance the
 *   structure holds.
 *
 * A zone (a field offering two field groups), an entry and a Single, under per-language storage.
 */
// Set before the harness boots: signing API keys reads it once.
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";

import { superAdminUser } from "../../../__tests__/fixtures/permission-holders";
import {
  defineCollection,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  group,
  number,
  text,
} from "../../../config";
import { describeEachDialectAndStorage } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";

import { documentRequests, one, type Doc } from "./helpers/document-requests";

const MAKER = "held-group-maker";
const SINGLES = 14;

/** The zone's one instance as a read gives it: its id, kind and words. */
const blockOf = (doc: Doc) => {
  const b = one(doc.block);
  return b === undefined
    ? null
    : { id: b.id, kind: b._componentType, words: b.words ?? null };
};

const card = (words: string, id?: unknown) => ({
  _componentType: "card",
  ...(id === undefined ? {} : { id }),
  words,
});

describeEachDialectAndStorage(
  "a held group's text belongs to its instance",
  (dialect, { perLanguageStorage }) => {
    let t: TestNextly;
    let by: Awaited<ReturnType<typeof documentRequests>>;
    let made = 0;
    let single = 0;

    beforeAll(async () => {
      const shape = {
        localized: true,
        status: true,
        versions: { drafts: true },
        fields: [
          text({ name: "title" }),
          fieldGroup({ name: "block", components: ["card", "tile"] }),
        ],
      };
      // A field of one field group, which a write keeps as its one stored instance whatever id it
      // is sent under: at the top level, and inside an ordinary group.
      const panelShape = {
        localized: true,
        status: true,
        versions: { drafts: true },
        fields: [
          text({ name: "title" }),
          fieldGroup({ name: "panel", component: "card" }),
          group({
            name: "frame",
            fields: [fieldGroup({ name: "panel", component: "card" })],
          }),
          // A field group placing one of its own: the inner instance a row of its own too.
          fieldGroup({ name: "shell", component: "shell" }),
        ],
      };
      t = await createTestNextly({
        dialect,
        perLanguageStorage,
        fieldGroups: [
          defineFieldGroup({
            slug: "card",
            localized: true,
            fields: [text({ name: "words" })],
          }),
          defineFieldGroup({
            slug: "tile",
            localized: true,
            fields: [text({ name: "words" })],
          }),
          defineFieldGroup({
            slug: "shell",
            localized: true,
            fields: [fieldGroup({ name: "panel", component: "card" })],
          }),
        ],
        collections: [
          defineCollection({ slug: "held_group_pages", ...shape }),
          defineCollection({ slug: "held_panel_pages", ...panelShape }),
          // An ordinary group declaring a field of its own named `id`: no field-group instance.
          defineCollection({
            slug: "held_group_boxes",
            localized: true,
            status: true,
            versions: { drafts: true },
            fields: [
              text({ name: "title" }),
              group({
                name: "box",
                fields: [number({ name: "id" }), text({ name: "label" })],
              }),
            ],
          }),
        ],
        singles: [
          ...Array.from({ length: SINGLES }, (_, n) =>
            defineSingle({ slug: `held_group_home_${n + 1}`, ...shape })
          ),
          ...[1, 2].map(n =>
            defineSingle({ slug: `held_panel_home_${n}`, ...panelShape })
          ),
        ],
        localization: { locales: ["en", "de"], defaultLocale: "en" },
      });
      await superAdminUser(t, MAKER);
    }, 120_000);

    beforeEach(async () => {
      by = await documentRequests(t, MAKER);
    });

    afterAll(async () => {
      await t?.destroy();
    });

    /** A document published in both languages, its zone holding a card with each one's text. */
    async function published(kind: "entry" | "Single") {
      let path: string;
      if (kind === "Single") {
        path = `singles/held_group_home_${++single}`;
        await by.ok(
          by.save(path, "en", {
            title: "one",
            block: card("Z en"),
            status: "published",
          })
        );
      } else {
        const created = await by.ok(
          by.send(
            "POST",
            "collections/held_group_pages/entries?locale=en&fallback-locale=none",
            {
              title: "one",
              slug: `held-group-${++made}`,
              block: card("Z en"),
              status: "published",
            }
          )
        );
        path = `collections/held_group_pages/entries/${String(created.id)}`;
      }
      const z = blockOf(await by.read(path, "en"));
      await by.ok(
        by.save(path, "de", {
          title: "eins",
          block: card("Z de", z?.id),
          status: "published",
        })
      );
      return { path, z: String(z?.id) };
    }

    const held = (path: string, locale: string) =>
      by.read(path, locale, "&draft=1");

    const discardShared = (path: string) =>
      by.send(
        "DELETE",
        `${path}/versions/working-draft?locale=en&fallback-locale=none&part=shared&_overwrite=true`
      );

    const VERSIONS = "nextly_versions";

    /**
     * Whether a stored version row is the document at `path`'s: of its collection or Single, and of
     * its entry. Every test's documents share the one versions table.
     */
    const ofDocument = (
      path: string,
      row: { scopeSlug?: unknown; entryId?: unknown }
    ) => {
      const [, slug, , entryId] = path.split("/");
      return (
        row.scopeSlug === slug &&
        (entryId === undefined || String(row.entryId) === entryId)
      );
    };

    /** Every working draft row of a language of the document at `path`, as stored. */
    async function draftsOf(path: string, locale: string) {
      const rows = await t.adapter.select<{
        id: string;
        scopeSlug: string;
        entryId: string;
        locale: string | null;
        versionNo: number | null;
        snapshot: unknown;
        isAutosave: unknown;
      }>(VERSIONS, {});
      return rows.filter(
        v => v.versionNo === null && v.locale === locale && ofDocument(path, v)
      );
    }

    /** A language's working draft of the document at `path`, as stored. */
    async function draftOf(path: string, locale: string) {
      const rows = (await draftsOf(path, locale)).filter(v => !v.isAutosave);
      expect(rows.length, `one ${locale} draft of ${path}`).toBe(1);
      return rows[0];
    }

    const snapshotOf = (snapshot: unknown): Doc =>
      (typeof snapshot === "string" ? JSON.parse(snapshot) : snapshot) as Doc;

    // Kept by part only under per-language storage. Broken by keying an ordinary group's text by
    // the field it declares named `id`: changed in English, German's pending text would be laid on
    // nothing and lost at its publish.
    it.skipIf(!perLanguageStorage)(
      "an ordinary group keeps a language's pending text when the shared part changes its `id` field",
      async () => {
        const created = await by.ok(
          by.send(
            "POST",
            "collections/held_group_boxes/entries?locale=en&fallback-locale=none",
            {
              title: "box",
              slug: `held-box-${++made}`,
              box: { id: 7, label: "Box en" },
              status: "published",
            }
          )
        );
        const path = `collections/held_group_boxes/entries/${String(created.id)}`;
        await by.ok(
          by.save(path, "de", {
            title: "Kiste",
            box: { id: 7, label: "Kiste" },
            status: "published",
          })
        );
        await by.ok(by.save(path, "de", { box: { id: 7, label: "Unsaved" } }));
        await by.ok(by.save(path, "en", { box: { id: 8, label: "Box en" } }));
        expect((await held(path, "de")).box).toMatchObject({
          id: 8,
          label: "Unsaved",
        });
        expect((await by.publish(path, { locales: "all" })).status).toBe(200);
        expect((await by.read(path, "de")).box).toMatchObject({
          id: 8,
          label: "Unsaved",
        });
      }
    );

    let panels = 0;
    /** A document with a panel at the top level and in its frame, live in both languages. */
    async function panelsLive(kind: "entry" | "Single") {
      const values = (words: string, at?: Doc) => ({
        panel: { ...(at ? { id: one(at.panel)?.id } : {}), words },
        frame: {
          panel: {
            ...(at ? { id: one((at.frame as Doc).panel)?.id } : {}),
            words: `${words} framed`,
          },
        },
        shell: {
          ...(at ? { id: one(at.shell)?.id } : {}),
          panel: {
            ...(at ? { id: innerOf(at)?.id } : {}),
            words: `${words} inside`,
          },
        },
      });
      let path: string;
      if (kind === "Single") {
        path = `singles/held_panel_home_${++panels}`;
        await by.ok(
          by.save(path, "en", {
            title: "one",
            ...values("P en"),
            status: "published",
          })
        );
      } else {
        const created = await by.ok(
          by.send(
            "POST",
            "collections/held_panel_pages/entries?locale=en&fallback-locale=none",
            {
              title: "one",
              slug: `held-panel-${++made}`,
              ...values("P en"),
              status: "published",
            }
          )
        );
        path = `collections/held_panel_pages/entries/${String(created.id)}`;
      }
      const en = await by.read(path, "en");
      await by.ok(
        by.save(path, "de", {
          title: "eins",
          ...values("P de", en),
          status: "published",
        })
      );
      return {
        path,
        top: String(one(en.panel)?.id),
        shell: String(one(en.shell)?.id),
        inner: String(innerOf(en)?.id),
      };
    }

    /** The panel inside a document's shell, as read. */
    const innerOf = (doc: Doc) => one(one(doc.shell)?.panel);

    // A field of one field group writes its one stored instance in place, whatever id it is sent
    // under, so the id a held change sends is not the one that goes live. Broken by keeping a
    // language's held text under the id sent: once English publishes, German's text is kept under
    // an id no instance has, and German's publish puts none of it live.
    for (const kind of ["entry", "Single"] as const) {
      it(`${kind}: a field of one field group sent under another id keeps each language's text, published one at a time`, async () => {
        const { path, top, shell, inner } = await panelsLive(kind);
        const sent = {
          id: randomUUID(),
          framed: randomUUID(),
          inner: randomUUID(),
        };
        const values = (words: string) => ({
          panel: { id: sent.id, words },
          frame: { panel: { id: sent.framed, words: `${words} framed` } },
          // The shell under its own id, the panel inside it under another.
          shell: {
            id: shell,
            panel: { id: sent.inner, words: `${words} inside` },
          },
        });
        await by.ok(by.save(path, "en", values("new en")));
        await by.ok(by.save(path, "de", values("new de")));
        // Kept by part, the held field's instance is already the stored one, as its write keeps
        // it. Kept whole, each language's draft holds the document as sent, and nothing is named.
        if (perLanguageStorage) {
          expect(one((await held(path, "de")).panel)).toMatchObject({
            id: top,
            words: "new de",
          });
        }
        await by.ok(by.save(path, "en", { status: "published" }));
        await by.ok(by.save(path, "de", { status: "published" }));
        for (const [locale, words] of [
          ["en", "new en"],
          ["de", "new de"],
        ] as const) {
          const doc = await by.read(path, locale);
          expect(one(doc.panel), locale).toMatchObject({ id: top, words });
          expect(innerOf(doc), locale).toMatchObject({
            id: inner,
            words: `${words} inside`,
          });
          // Inside an ordinary group the field group is part of the group's value, and keeps the
          // id it is sent under.
          expect(one((doc.frame as Doc).panel), locale).toMatchObject({
            id: sent.framed,
            words: `${words} framed`,
          });
        }
      });
    }

    for (const kind of ["entry", "Single"] as const) {
      // Kept by part only under per-language storage.
      it.skipIf(!perLanguageStorage)(
        `${kind}: text written for an instance put in another's place is not laid on the next one, and comes back with it`,
        async () => {
          const { path, z } = await published(kind);
          const x = randomUUID();
          // English puts X in Z's place; German writes X's text.
          await by.ok(by.save(path, "en", { block: card("X en", x) }));
          await by.ok(by.save(path, "de", { block: card("X de", x) }));
          expect(blockOf(await held(path, "de"))).toEqual({
            id: x,
            kind: "card",
            words: "X de",
          });
          // English puts Z back: German's text for X is not Z's, and Z reads as German has it live.
          await by.ok(by.save(path, "en", { block: card("Z en", z) }));
          expect(blockOf(await held(path, "de"))).toEqual({
            id: z,
            kind: "card",
            words: "Z de",
          });
          // Published, English has Z back with its text and German keeps Z's.
          expect((await by.publish(path, { locales: "all" })).status).toBe(200);
          expect(blockOf(await by.read(path, "en"))).toEqual({
            id: z,
            kind: "card",
            words: "Z en",
          });
          expect(blockOf(await by.read(path, "de"))).toEqual({
            id: z,
            kind: "card",
            words: "Z de",
          });
        }
      );

      // Kept by part only under per-language storage. Broken by storing the replacement under an id
      // other than the one the held change named it by, which German's held text is kept under.
      it.skipIf(!perLanguageStorage)(
        `${kind}: an id-less instance of the other kind, published in English with the shared part, keeps German's held text`,
        async () => {
          const { path } = await published(kind);
          await by.ok(
            by.save(path, "en", {
              block: { _componentType: "tile", words: "T en" },
            })
          );
          const named = blockOf(await held(path, "en"));
          await by.ok(
            by.save(path, "de", {
              block: { _componentType: "tile", id: named?.id, words: "T de" },
            })
          );
          const english = await by.publish(path, {
            locales: ["en"],
            shared: true,
          });
          expect(english.status, JSON.stringify(english.json)).toBe(200);
          const live = blockOf(await by.read(path, "en"));
          expect(live).toEqual({ id: named?.id, kind: "tile", words: "T en" });
          expect(blockOf(await held(path, "de"))).toEqual({
            id: named?.id,
            kind: "tile",
            words: "T de",
          });
          expect((await by.publish(path, { locales: ["de"] })).status).toBe(
            200
          );
          expect(blockOf(await by.read(path, "de"))).toEqual({
            id: named?.id,
            kind: "tile",
            words: "T de",
          });
        }
      );

      // Kept by part only under per-language storage. Broken by keeping the stored card's id for a
      // tile put in its place: German's text held for the card would be laid on the tile.
      it.skipIf(!perLanguageStorage)(
        `${kind}: an instance of the other kind sent under the stored one's id is a new one, and takes none of its held text`,
        async () => {
          const { path, z } = await published(kind);
          await by.ok(by.save(path, "de", { block: card("Z de held", z) }));
          const tile = (words: string) => ({
            _componentType: "tile",
            id: z,
            words,
          });
          await by.ok(by.save(path, "en", { block: tile("T en") }));
          const en = blockOf(await held(path, "en"));
          expect(en).toMatchObject({ kind: "tile", words: "T en" });
          expect(en?.id).not.toBe(z);
          // German sends the tile under the card's id too: the same new instance.
          expect(blockOf(await held(path, "de"))).toEqual({
            id: en?.id,
            kind: "tile",
            words: null,
          });
          await by.ok(by.save(path, "de", { block: tile("T de") }));
          expect((await by.publish(path, { locales: "all" })).status).toBe(200);
          expect(blockOf(await by.read(path, "en"))).toEqual({
            id: en?.id,
            kind: "tile",
            words: "T en",
          });
          expect(blockOf(await by.read(path, "de"))).toEqual({
            id: en?.id,
            kind: "tile",
            words: "T de",
          });
        }
      );

      // Kept by part only under per-language storage. Broken by keeping a client's own name for a
      // new instance: its text would be kept by field name, and the publish would store it under
      // a fresh id.
      it.skipIf(!perLanguageStorage)(
        `${kind}: an instance a client names with an id of its own is one instance in every language, published one at a time`,
        async () => {
          const { path, z } = await published(kind);
          await by.ok(by.save(path, "en", { block: card("N en", "card-1") }));
          await by.ok(by.save(path, "de", { block: card("N de", "card-1") }));
          const en = blockOf(await held(path, "en"));
          expect(en).toMatchObject({ kind: "card", words: "N en" });
          expect(en?.id).toMatch(/^[0-9a-f-]{36}$/);
          expect(en?.id).not.toBe(z);
          expect(blockOf(await held(path, "de"))).toEqual({
            id: en?.id,
            kind: "card",
            words: "N de",
          });
          await by.ok(by.save(path, "en", { status: "published" }));
          expect(blockOf(await by.read(path, "en"))).toEqual(en);
          await by.ok(by.save(path, "de", { status: "published" }));
          expect(blockOf(await by.read(path, "de"))).toEqual({
            id: en?.id,
            kind: "card",
            words: "N de",
          });
        }
      );

      // Kept whole, a draft names no instance: the write itself never stores a new instance under
      // the id of the stored one it replaces.
      it.skipIf(perLanguageStorage)(
        `${kind}: kept whole, an instance of the other kind sent under the stored one's id goes live under its own`,
        async () => {
          const { path, z } = await published(kind);
          await by.ok(
            by.save(path, "en", {
              block: { _componentType: "tile", id: z, words: "T en" },
            })
          );
          expect((await by.publish(path, { locales: "all" })).status).toBe(200);
          const en = blockOf(await by.read(path, "en"));
          expect(en).toMatchObject({ kind: "tile", words: "T en" });
          expect(en?.id).not.toBe(z);
        }
      );

      // Kept whole, each language's draft holds the document: an instance held with no id is not
      // named, so two languages' instances are one, put in the stored one's place once.
      it.skipIf(perLanguageStorage)(
        `${kind}: kept whole, an id-less instance of the other kind saved in two languages goes live as one`,
        async () => {
          const { path, z } = await published(kind);
          for (const locale of ["en", "de"]) {
            await by.ok(
              by.save(path, locale, {
                block: { _componentType: "tile", words: `T ${locale}` },
              })
            );
          }
          expect((await by.publish(path, { locales: "all" })).status).toBe(200);
          const en = blockOf(await by.read(path, "en"));
          expect(en).toMatchObject({ kind: "tile", words: "T en" });
          expect(en?.id).not.toBe(z);
          expect(blockOf(await by.read(path, "de"))).toEqual({
            id: en?.id,
            kind: "tile",
            words: "T de",
          });
        }
      );

      // Kept by part only under per-language storage. Broken by storing the replacement under an id
      // other than the one German's held text is kept by.
      it.skipIf(!perLanguageStorage)(
        `${kind}: an instance put in another's place and published one language at a time keeps each language's text`,
        async () => {
          const { path, z } = await published(kind);
          const x = randomUUID();
          await by.ok(by.save(path, "en", { block: card("X en", x) }));
          await by.ok(by.save(path, "de", { block: card("X de", x) }));
          // English goes live alone, through an ordinary save that publishes.
          await by.ok(by.save(path, "en", { status: "published" }));
          expect(blockOf(await by.read(path, "en"))).toEqual({
            id: x,
            kind: "card",
            words: "X en",
          });
          // German's held text is still the new card's, and goes live with German.
          expect(blockOf(await held(path, "de"))).toEqual({
            id: x,
            kind: "card",
            words: "X de",
          });
          await by.ok(by.save(path, "de", { status: "published" }));
          expect(blockOf(await by.read(path, "de"))).toEqual({
            id: x,
            kind: "card",
            words: "X de",
          });
          expect(x).not.toBe(z);
        }
      );

      // Kept by part only under per-language storage.
      it.skipIf(!perLanguageStorage)(
        `${kind}: an instance put in the stored one's place with no id is named, and keeps its own text`,
        async () => {
          const { path, z } = await published(kind);
          await by.ok(
            by.save(path, "en", {
              block: { _componentType: "tile", words: "T en" },
            })
          );
          const first = blockOf(await held(path, "en"));
          expect(first?.kind).toBe("tile");
          expect(typeof first?.id).toBe("string");
          expect(first?.id).not.toBe(z);
          // The same id on every read, and German's held read lays no Z text on it.
          expect(blockOf(await held(path, "en"))?.id).toBe(first?.id);
          expect(blockOf(await held(path, "de"))).toEqual({
            id: first?.id,
            kind: "tile",
            words: null,
          });
        }
      );

      // Kept by part only under per-language storage.
      it.skipIf(!perLanguageStorage)(
        `${kind}: an instance sent back with no id, of the stored one's field group, is the stored one`,
        async () => {
          const { path, z } = await published(kind);
          await by.ok(by.save(path, "en", { block: card("Z en again") }));
          await by.ok(by.save(path, "de", { block: card("Z de again") }));
          expect(blockOf(await held(path, "de"))).toEqual({
            id: z,
            kind: "card",
            words: "Z de again",
          });
          await by.ok(by.publish(path, { locales: "all" }));
          expect(blockOf(await by.read(path, "en"))?.words).toBe("Z en again");
          expect(blockOf(await by.read(path, "de"))?.words).toBe("Z de again");
        }
      );

      // Kept by part only under per-language storage.
      it.skipIf(!perLanguageStorage)(
        `${kind}: a restore bringing an instance back under its id lays the text held for it again`,
        async () => {
          const { path, z } = await published(kind);
          // German holds new text for Z; English then puts Y in its place.
          await by.ok(by.save(path, "de", { block: card("Z de held", z) }));
          await by.ok(
            by.save(path, "en", {
              block: {
                _componentType: "tile",
                id: randomUUID(),
                words: "Y en",
              },
            })
          );
          // Both read Y: German's draft holds text for Z alone, so Y reads in German with none,
          // never as the replaced card.
          expect({
            en: blockOf(await held(path, "en")),
            de: blockOf(await held(path, "de")),
          }).toMatchObject({
            en: { kind: "tile", words: "Y en" },
            de: { kind: "tile", words: null },
          });
          // English brings Z back from its history.
          const back = await by.restore(
            path,
            "en",
            version => one(version.block)?.id === z
          );
          expect(back.status, JSON.stringify(back.json)).toBeLessThan(300);
          expect(blockOf(await held(path, "de"))).toEqual({
            id: z,
            kind: "card",
            words: "Z de held",
          });
        }
      );

      // Kept by part only under per-language storage.
      it.skipIf(!perLanguageStorage)(
        `${kind}: German text held before it was kept by instance is laid as it was, and keyed by its next save`,
        async () => {
          const { path, z } = await published(kind);
          await by.ok(by.save(path, "de", { block: card("Z de held", z) }));
          // As an earlier release stored it: the group's text by field name.
          const drafts = await draftsOf(path, "de");
          expect(drafts.length, "German's draft").toBeGreaterThan(0);
          for (const draft of drafts) {
            await t.adapter.update(
              VERSIONS,
              {
                snapshot: JSON.stringify({
                  ...snapshotOf(draft.snapshot),
                  block: { words: "old de" },
                }),
              },
              { and: [{ column: "id", op: "=", value: draft.id }] }
            );
          }
          expect(blockOf(await held(path, "de"))?.words).toBe("old de");
          // Its next save keeps it by the instance it is on.
          await by.ok(by.save(path, "de", { title: "neu" }));
          const kept = snapshotOf((await draftOf(path, "de")).snapshot);
          expect(Object.keys(kept.block as Doc)).toEqual([z]);
          await by.ok(by.publish(path, { locales: "all" }));
          expect(blockOf(await by.read(path, "de"))?.words).toBe("old de");
        }
      );

      // Kept by part only under per-language storage; a duplicate is an entry's.
      it.skipIf(!perLanguageStorage || kind === "Single")(
        `${kind}: an entry with a held replacement can be duplicated, and keeps its own held text`,
        async () => {
          const { path } = await published(kind);
          const x = randomUUID();
          await by.ok(by.save(path, "en", { block: card("X en", x) }));
          await by.ok(by.save(path, "de", { block: card("X de", x) }));
          const copy = await by.send("POST", `${path}/duplicate`, {});
          expect(copy.status, JSON.stringify(copy.json)).toBeLessThan(300);
          const copyPath = `collections/held_group_pages/entries/${String(copy.doc.id)}`;
          // The copy is of the live entry: an instance of its own, and none of the source's held
          // change.
          const copied = blockOf(await held(copyPath, "en"));
          expect(copied).toMatchObject({ kind: "card", words: "Z en" });
          expect(copied?.id).not.toBe(x);
          expect(blockOf(await held(path, "de"))).toEqual({
            id: x,
            kind: "card",
            words: "X de",
          });
        }
      );

      // Kept by part only under per-language storage.
      // A Single's shared part keeps no draft of its own to discard: an entry's.
      it.skipIf(!perLanguageStorage || kind === "Single")(
        `${kind}: an unrelated German save after a replacement, then the shared part discarded, keeps German's live text`,
        async () => {
          const { path, z } = await published(kind);
          await by.ok(
            by.save(path, "en", { block: card("Y en", randomUUID()) })
          );
          await by.ok(by.save(path, "de", { title: "neu" }));
          const discarded = await discardShared(path);
          expect(discarded.status, JSON.stringify(discarded.json)).toBeLessThan(
            300
          );
          expect(blockOf(await held(path, "de"))).toEqual({
            id: z,
            kind: "card",
            words: "Z de",
          });
        }
      );
    }
  }
);
