/**
 * A field-group instance a held change adds goes live with its declared defaults.
 *
 * The save that publishes a held change writes such an instance as a new row, and a new row takes
 * its field group's defaults. The check before it judged the instance as if it were already a
 * stored row, without them, so a required field with a default refused the publish of an instance
 * its author could not have completed. The check now fills defaults for exactly the instances the
 * save will create, told by the same rule as the save; a stored instance is judged as it is kept.
 *
 * No field rule here: the refusal had nothing to do with who publishes.
 */
// Set before the harness boots: signing API keys reads it once.
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { superAdminUser } from "../../../__tests__/fixtures/permission-holders";
import {
  defineCollection,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  relationship,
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

import { documentRequests, one, type Doc } from "./helpers/document-requests";

const MAKER = "defaults-maker";

describeEachDialect("a held new instance goes live", dialect => {
  describe.each(STORAGE_MODES)("$name", ({ perLanguageStorage }) => {
    let t: TestNextly;
    let by: Awaited<ReturnType<typeof documentRequests>>;

    beforeAll(async () => {
      const shape = {
        localized: true,
        status: true,
        versions: { drafts: true },
        fields: [
          text({ name: "title" }),
          fieldGroup({ name: "lead", components: ["card", "panel"] }),
          fieldGroup({ name: "cards", component: "card", repeatable: true }),
        ],
      };
      t = await createTestNextly({
        dialect,
        perLanguageStorage,
        fieldGroups: [
          defineFieldGroup({
            slug: "card",
            localized: true,
            fields: [
              text({ name: "words" }),
              text({ name: "kind", required: true, defaultValue: "plain" }),
            ],
          }),
          defineFieldGroup({
            slug: "panel",
            fields: [text({ name: "words" })],
          }),
        ],
        collections: [
          defineCollection({ slug: "held_pages", ...shape }),
          // Kept in one language: no translation of its own.
          defineCollection({
            slug: "plain_pages",
            ...shape,
            localized: false,
          }),
          defineCollection({ slug: "tags", fields: [text({ name: "title" })] }),
          // A required many-to-many field beside the field group.
          defineCollection({
            slug: "tagged_pages",
            ...shape,
            fields: [
              ...shape.fields,
              relationship({
                name: "tags",
                relationTo: "tags",
                hasMany: true,
                required: true,
              }),
            ],
          }),
        ],
        singles: [defineSingle({ slug: "held_home", ...shape })],
        localization: { locales: ["en", "de"], defaultLocale: "en" },
      });
      await superAdminUser(t, MAKER);
    }, 120_000);

    // A key of each test's own: a key's hourly budget is not what is judged here.
    beforeEach(async () => {
      by = await documentRequests(t, MAKER);
    });

    afterAll(async () => {
      await t?.destroy();
    });

    /** A published entry holding `content`. */
    async function entry(content: Doc): Promise<string> {
      const created = await by.ok(
        by.send(
          "POST",
          "collections/held_pages/entries?locale=en&fallback-locale=none",
          { title: "one", status: "published", ...content }
        )
      );
      return `collections/held_pages/entries/${String(created.id)}`;
    }

    /** The Single, published holding `content` and nothing else. */
    async function single(content: Doc): Promise<string> {
      const path = "singles/held_home";
      // Set afresh: a change an earlier test left waiting is dropped first.
      for (const locale of ["en", "de"]) await by.discard(path, locale);
      await by.ok(
        by.save(path, "en", {
          title: "one",
          lead: null,
          cards: [],
          status: "published",
          ...content,
        })
      );
      return path;
    }

    /** `change` held, then published: by saving it published, or by publishing its parts. */
    const heldThenPublished = async (
      path: string,
      change: Doc,
      how: "saved published" | "parts published"
    ) => {
      await by.ok(by.save(path, "en", change));
      return how === "saved published"
        ? by.send("PATCH", `${path}?locale=en&fallback-locale=none`, {
            status: "published",
            _overwrite: true,
          })
        : by.publish(path, { locales: ["en"], shared: true });
    };

    // Published by saving it published. Publishing chosen parts judges the shared part's change on
    // its own, without its language's text, and refuses a new translated instance whatever values
    // it was given, its default or not: apart from defaults, and left to its own change.
    const ways = ["saved published"] as const;

    describe.each(ways)("an entry's change, %s", how => {
      // A new instance's translatable values are per language: the save fills its defaults in the
      // language it writes. The other language holds what a direct save leaves it, never the first
      // language's value.
      it("leaves the other language as a direct save does, without the first one's value", async () => {
        const instance = { _componentType: "card", words: "new" };
        const germanOf = async (path: string) => {
          const { kind, words } = one((await by.read(path, "de")).lead) ?? {};
          return { kind: kind ?? null, words: words ?? null };
        };
        // Each live in German too before the instance is added in English alone.
        const held = await entry({ lead: null });
        const direct = await entry({ lead: null });
        for (const path of [held, direct]) {
          await by.ok(
            by.save(path, "de", { title: "eins", status: "published" })
          );
        }
        const answer = await heldThenPublished(held, { lead: instance }, how);
        expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
        await by.ok(
          by.save(direct, "en", { lead: instance, status: "published" })
        );
        expect(one((await by.read(held, "en")).lead)).toMatchObject({
          words: "new",
          kind: "plain",
        });
        const german = await germanOf(held);
        expect(german).toEqual(await germanOf(direct));
        expect(german.words).not.toBe("new");
      });

      it("adds the field's one instance, which takes its default", async () => {
        const path = await entry({ lead: null });
        const answer = await heldThenPublished(
          path,
          { lead: { _componentType: "card", words: "new" } },
          how
        );
        expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
        const { lead } = await by.read(path, "en");
        expect(one(lead)).toMatchObject({ words: "new", kind: "plain" });
      });

      it("puts an instance of another kind in place of the stored one", async () => {
        const path = await entry({
          lead: { _componentType: "panel", words: "first" },
        });
        const answer = await heldThenPublished(
          path,
          { lead: { id: randomUUID(), _componentType: "card", words: "new" } },
          how
        );
        expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
        const { lead } = await by.read(path, "en");
        expect(one(lead)).toMatchObject({
          _componentType: "card",
          words: "new",
          kind: "plain",
        });
      });

      it("puts another kind in place of the stored one without ids, as the form sends it", async () => {
        const path = await entry({
          lead: { _componentType: "panel", words: "first" },
        });
        const answer = await heldThenPublished(
          path,
          { lead: { _componentType: "card", words: "new" } },
          how
        );
        expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
        expect(one((await by.read(path, "en")).lead)).toMatchObject({
          _componentType: "card",
          words: "new",
          kind: "plain",
        });
      });

      it("adds a row to a list, beside a stored one", async () => {
        const path = await entry({ cards: [{ words: "first", kind: "bold" }] });
        const { cards } = await by.read(path, "en", "&draft=1");
        // Under an id of its own, as the editor sends a row it adds.
        const answer = await heldThenPublished(
          path,
          { cards: [...(cards as Doc[]), { id: randomUUID(), words: "new" }] },
          how
        );
        expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
        const live = (await by.read(path, "en")).cards as Doc[];
        expect(live.map(({ words, kind }) => ({ words, kind }))).toEqual([
          { words: "first", kind: "bold" },
          { words: "new", kind: "plain" },
        ]);
      });
    });

    /** A published page of the collection kept in one language, and a change adding an instance. */
    async function plainPage() {
      const created = await by.ok(
        by.send("POST", "collections/plain_pages/entries", {
          title: "one",
          status: "published",
          lead: null,
        })
      );
      return {
        path: `collections/plain_pages/entries/${String(created.id)}`,
        change: { lead: { _componentType: "card", words: "new" } },
      };
    }

    // Stored as declared, a document of one language with a translated field group keeps no
    // pending change, so there the change is made in the publish itself.
    it("goes live on a collection kept in one language, saved published", async () => {
      const { path, change } = await plainPage();
      if (perLanguageStorage) {
        await by.ok(by.send("PATCH", path, { ...change, _overwrite: true }));
      }
      const answer = await by.send("PATCH", path, {
        ...(perLanguageStorage ? {} : change),
        status: "published",
        _overwrite: true,
      });
      expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
      const live = await by.ok(by.send("GET", path));
      expect(one(live.lead)).toMatchObject({ words: "new", kind: "plain" });
    });

    it.skipIf(perLanguageStorage)(
      "is refused as a pending change there, which leaves the live page as it was",
      async () => {
        const { path, change } = await plainPage();
        const saved = await by.send("PATCH", path, {
          ...change,
          _overwrite: true,
        });
        expect(saved.status, JSON.stringify(saved.json)).toBe(409);
        expect(JSON.stringify(saved.json)).toContain(
          "can't keep a pending change"
        );
        expect(one((await by.ok(by.send("GET", path))).lead)).toBeFalsy();
      }
    );

    // A release judges each document going live as the publish does, with the batch's reads.
    it("is ready to go live in a release", async () => {
      const path = await entry({ lead: null });
      await by.ok(
        by.save(path, "en", { lead: { _componentType: "card", words: "new" } })
      );
      const entryId = path.split("/").pop()!;
      const release = await t.nextly.releases.create({ title: "Launch" });
      await t.nextly.releases.addMember({
        releaseId: release.id,
        locale: null,
        userId: MAKER,
        scopeKind: "collection",
        scopeSlug: "held_pages",
        entryId,
        action: "publish",
      });
      const readiness = await t.nextly.releases.readiness({
        releaseId: release.id,
      });
      expect(readiness.hard).toEqual([]);
    });

    // Two documents going live together share one read of their stored relations. The defaults'
    // own read of the instances must not leave the other relations read as empty for the next.
    it.each(["a release's readiness", "a publish of both at once"])(
      "goes live in %s beside a document whose change leaves a required link as stored",
      async how => {
        const tag = await by.ok(
          by.send("POST", "collections/tags/entries", { title: "t" })
        );
        const tags = [String(tag.id)];
        const pageWith = async () => {
          const created = await by.ok(
            by.send(
              "POST",
              "collections/tagged_pages/entries?locale=en&fallback-locale=none",
              { title: "one", status: "published", lead: null, tags }
            )
          );
          return String(created.id);
        };
        const first = await pageWith();
        const second = await pageWith();
        const lead = { _componentType: "card", words: "new" };
        // The first change names every relation field; the second leaves its tags as stored.
        await by.ok(
          by.save(`collections/tagged_pages/entries/${first}`, "en", {
            lead,
            cards: [],
            tags,
          })
        );
        await by.ok(
          by.save(`collections/tagged_pages/entries/${second}`, "en", { lead })
        );
        if (how === "a publish of both at once") {
          const answer = await by.send(
            "POST",
            "collections/tagged_pages/entries/bulk-update?locale=en",
            {
              ids: [first, second],
              data: { status: "published", _overwrite: true },
            }
          );
          expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
          expect(JSON.stringify(answer.json)).not.toMatch(/required/);
          const live = await by.read(
            `collections/tagged_pages/entries/${second}`,
            "en"
          );
          expect(one(live.lead)).toMatchObject({ kind: "plain" });
          expect((live.tags as unknown[]).length).toBe(1);
          return;
        }
        const release = await t.nextly.releases.create({ title: "Two" });
        for (const entryId of [first, second]) {
          await t.nextly.releases.addMember({
            releaseId: release.id,
            locale: null,
            userId: MAKER,
            scopeKind: "collection",
            scopeSlug: "tagged_pages",
            entryId,
            action: "publish",
          });
        }
        const readiness = await t.nextly.releases.readiness({
          releaseId: release.id,
        });
        expect(readiness.hard).toEqual([]);
      }
    );

    // The shared part published on its own carries a new instance's structure and no language's
    // text, which stays held in its language: the instance goes live without it, each text empty.
    // A required text with a default takes that default, as a direct save fills it; published with
    // its language, the instance then gets its text.
    describe.each(perLanguageStorage ? ["an entry", "a Single"] : [])(
      "the shared part of %s published alone",
      what => {
        const documentOf = () =>
          what === "an entry" ? entry({ lead: null }) : single({});

        it("puts the new instance live and keeps its text held in its language", async () => {
          const path = await documentOf();
          await by.ok(
            by.save(path, "en", {
              lead: { _componentType: "panel", words: "p" },
            })
          );
          const shared = await by.publish(path, { locales: [], shared: true });
          expect(shared.status, JSON.stringify(shared.json)).toBeLessThan(300);
          expect(one((await by.read(path, "en")).lead)).toMatchObject({
            _componentType: "panel",
          });
          expect(
            one((await by.read(path, "en", "&draft=1")).lead)
          ).toMatchObject({
            _componentType: "panel",
            words: "p",
          });
          const english = await by.publish(path, { locales: ["en"] });
          expect(english.status, JSON.stringify(english.json)).toBeLessThan(
            300
          );
          expect(one((await by.read(path, "en")).lead)).toMatchObject({
            words: "p",
          });
        });

        // The instance's own default fills its required text, for an entry and a Single alike; its
        // held text goes live with its language.
        it("fills a required text from its default, keeps the held text, and puts it live with its language", async () => {
          const path = await documentOf();
          await by.ok(
            by.save(path, "en", {
              lead: { _componentType: "card", words: "new" },
              cards: [{ id: randomUUID(), words: "row" }],
            })
          );
          const shared = await by.publish(path, {
            locales: [],
            shared: true,
          });
          expect(shared.status, JSON.stringify(shared.json)).toBeLessThan(300);
          expect(one((await by.read(path, "en")).lead)).toMatchObject({
            _componentType: "card",
            kind: "plain",
          });
          expect(
            one((await by.read(path, "en", "&draft=1")).lead)
          ).toMatchObject({
            _componentType: "card",
            words: "new",
          });
          const both = await by.send(
            "PATCH",
            `${path}?locale=en&fallback-locale=none`,
            { status: "published", _overwrite: true }
          );
          expect(both.status, JSON.stringify(both.json)).toBeLessThan(300);
          const live = await by.read(path, "en");
          expect(one(live.lead)).toMatchObject({
            words: "new",
            kind: "plain",
          });
          expect(one(live.cards)).toMatchObject({
            words: "row",
            kind: "plain",
          });
        });
      }
    );

    // A Single's publish judges no field-group instance as a stored row, so it never had this.
    it("goes live on a Single too, saved published", async () => {
      const path = await single({});
      const answer = await heldThenPublished(
        path,
        {
          lead: { _componentType: "card", words: "new" },
          cards: [{ words: "row" }],
        },
        "saved published"
      );
      expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
      const live = await by.read(path, "en");
      expect(one(live.lead)).toMatchObject({ words: "new", kind: "plain" });
      expect(one(live.cards)).toMatchObject({ words: "row", kind: "plain" });
    });
  });
});
