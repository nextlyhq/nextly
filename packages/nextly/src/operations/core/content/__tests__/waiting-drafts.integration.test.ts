/**
 * What `content.get` and `content.list` say of an entry whose published words have a draft
 * waiting beside them, and which words the revision they give belongs to.
 *
 * - a read that doesn't show the draft gives no revision, and says that a draft is waiting;
 * - with `draft` a person who may change the entry is shown the draft and its revision, and a save
 *   made with it keeps what the draft held; one who may not is shown the entry without it, with no
 *   revision, and told why;
 * - with no draft waiting, or one waiting in another language only, the revision is there;
 * - a draft saved while the entry is read costs that read its revision;
 * - a list marks those entries alone, on every page, whatever fields were asked for;
 * - a field kept from the person stays kept in the draft.
 *
 * What separates a correct read from a plausible broken one: an entry's version counts its draft's
 * saves too, so a revision beside words that don't have them looks as right as any other.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { perLanguageStorageSuite } from "../../../../__tests__/storage-layout";
import { adapterOf } from "../../../../cli/__tests__/helpers/local-people";
import { Nextly } from "../../../../direct-api/nextly";
import { VersionsRepository } from "../../../../domains/versions/versions-repository";
import { NextlyError } from "../../../../errors/nextly-error";
import { getConfiguredTestDialects } from "../../../../plugins/test-nextly";
import { CONTENT_OPERATIONS } from "../index";
import type { ContentItem, ListOutput } from "../input";
import { LISTED_WITHOUT_DRAFTS } from "../waiting-drafts";

import {
  BANNER,
  contentSite,
  made,
  NEWS,
  POSTS,
  richTextOf,
  type ContentSite,
  type Reader,
} from "./content-site";

// Changes kept by part, as every installation keeps them.
perLanguageStorageSuite();

const [list] = CONTENT_OPERATIONS;

describe.each(getConfiguredTestDialects())(
  "reading an entry with a draft waiting (%s)",
  dialect => {
    let site: ContentSite;

    beforeAll(async () => {
      site = await contentSite(dialect);
    }, 180_000);
    afterAll(async () => {
      await site?.destroy();
    });

    async function answer<T>(
      reader: Reader,
      operation: "content.get" | "content.list",
      input: Record<string, unknown>
    ): Promise<T> {
      const outcome = await site.run(reader, operation, input);
      if (outcome.status !== "done") {
        throw new Error(`ended ${outcome.status}`, { cause: outcome.error });
      }
      return outcome.result as T;
    }
    const get = (reader: Reader, input: Record<string, unknown>) =>
      answer<ContentItem>(reader, "content.get", input);
    const listed = (reader: Reader, input: Record<string, unknown>) =>
      answer<ListOutput>(reader, "content.list", input);

    const ed = () => new Nextly({ user: { id: "ed" } });
    /** The entry as its editor reads it to change it: the draft where there is one. */
    const latest = (id: string, locale = "en") =>
      ed().findByID({
        collection: NEWS,
        id,
        draft: true,
        status: "all",
        locale,
      });
    /** A change saved by the editor on the newest words. */
    async function changed(
      id: string,
      data: Record<string, unknown>,
      locale = "en"
    ): Promise<void> {
      const { _rev } = (await latest(id, locale)) as { _rev?: string };
      await ed().update({
        collection: NEWS,
        id,
        locale,
        data: { ...data, _rev },
      });
    }
    /** A published entry, in English alone unless a German title is given. */
    async function published(title: string, german?: string): Promise<string> {
      const id = await made(site, NEWS, {
        title,
        body: richTextOf("Soup", "Hot."),
        stars: 1,
        secret: "the recipe",
        status: "published",
      });
      if (german !== undefined) {
        await site.t.nextly.update({
          collection: NEWS,
          id,
          locale: "de",
          data: { title: german, status: "published", _overwrite: true },
        });
      }
      return id;
    }

    describe.each([
      [
        "this machine",
        (id: "ada" | "ed" | "vi") => Promise.resolve(site.local(id)),
      ],
      ["the site's door", (id: "ada" | "ed" | "vi") => site.signedIn(id)],
    ] as const)("through %s", (_door, as) => {
      it("gives the revision of the words it shows, and none where a draft is waiting", async () => {
        const id = await published("Spring");
        const asked = { collection: NEWS, id };
        for (const who of ["ada", "ed", "vi"] as const) {
          const before = await get(await as(who), asked);
          expect(before).toMatchObject({ title: "Spring" });
          expect(before._rev).toEqual(expect.any(String));
          expect(before).not.toHaveProperty("_draft");
          expect(before).not.toHaveProperty("_note");
        }
        await changed(id, { title: "Spring, changed" });
        for (const who of ["ada", "ed", "vi"] as const) {
          for (const status of [undefined, "published", "all"]) {
            const now = await get(await as(who), {
              ...asked,
              ...(status === undefined ? {} : { status }),
            });
            expect(now).toMatchObject({ title: "Spring", _draft: "waiting" });
            expect(now).not.toHaveProperty("_rev");
            expect(now._note).toMatch(/No revision \(_rev\).*--draft/);
          }
        }
        // Published, it is the entry's own again.
        await site.t.nextly.publish({
          collection: NEWS,
          id,
          locales: ["en"],
          data: { _overwrite: true },
        });
        const after = await get(await as("ed"), asked);
        expect(after).toMatchObject({ title: "Spring, changed" });
        expect(after._rev).toBe(((await latest(id)) as { _rev?: string })._rev);
        expect(after).not.toHaveProperty("_draft");
      });

      it("shows the draft to those who may change it, with the revision to save it with", async () => {
        const id = await published("Summer");
        await changed(id, { title: "Summer, changed" });
        const asked = { collection: NEWS, id, draft: true };
        const shown = await get(await as("ed"), asked);
        expect(shown).toMatchObject({
          title: "Summer, changed",
          stars: 1,
          _draft: "shown",
        });
        expect(shown).not.toHaveProperty("_isWorkingDraft");
        expect(shown._note).toContain("Visitors don't see them");
        // Kept from the editor in the draft as in the entry.
        expect(shown).not.toHaveProperty("secret");
        expect(await get(await as("ada"), asked)).toMatchObject({
          title: "Summer, changed",
          secret: "the recipe",
        });
        await ed().update({
          collection: NEWS,
          id,
          data: { stars: 5, _rev: String(shown._rev) },
        });
        expect(await get(await as("ed"), asked)).toMatchObject({
          title: "Summer, changed",
          stars: 5,
        });
        expect(
          await get(await as("ed"), { collection: NEWS, id })
        ).toMatchObject({ title: "Summer", stars: 1 });
      });

      it("shows someone who may not change it the entry without its draft, and why no revision", async () => {
        const id = await published("Autumn");
        await changed(id, { title: "Autumn, changed" });
        const shown = await get(await as("vi"), {
          collection: NEWS,
          id,
          draft: true,
        });
        expect(shown).toMatchObject({ title: "Autumn", _draft: "waiting" });
        expect(shown).not.toHaveProperty("_rev");
        expect(shown._note).toMatch(/you may not see it.*No revision/);
        expect(JSON.stringify(shown)).not.toContain("Autumn, changed");
      });

      it("does the same for a Single", async () => {
        const save = (data: Record<string, unknown>) =>
          site.t.nextly.updateSingle({
            slug: BANNER,
            data: { ...data, _overwrite: true },
          });
        await save({ headline: "Open", status: "published" });
        const asked = { single: BANNER };
        expect(await get(await as("ed"), asked)).toMatchObject({
          headline: "Open",
          _rev: expect.any(String),
        });
        await save({ headline: "Closed" });
        for (const who of ["ed", "vi"] as const) {
          const now = await get(await as(who), asked);
          expect(now).toMatchObject({ headline: "Open", _draft: "waiting" });
          expect(now).not.toHaveProperty("_rev");
        }
        expect(
          await get(await as("ed"), { ...asked, draft: true })
        ).toMatchObject({
          headline: "Closed",
          _draft: "shown",
          _rev: expect.any(String),
        });
        const withheld = await get(await as("vi"), { ...asked, draft: true });
        expect(withheld).toMatchObject({ headline: "Open", _draft: "waiting" });
        expect(withheld).not.toHaveProperty("_rev");
      });
    });

    it("says so where a draft was asked for and none is waiting", async () => {
      const id = await published("Alone");
      expect(
        await get(site.local("ed"), { collection: NEWS, id, draft: true })
      ).toMatchObject({
        title: "Alone",
        status: "published",
        _draft: "none",
        _note: expect.stringContaining("No later changes are waiting"),
        _rev: expect.any(String),
      });
      // One that was never published is its own draft, and is found without a status.
      const never = await made(site, NEWS, { title: "Never", status: "draft" });
      expect(
        await get(site.local("ed"), {
          collection: NEWS,
          id: never,
          draft: true,
        })
      ).toMatchObject({ title: "Never", status: "draft", _draft: "none" });
    });

    it("counts only the language read: another one's draft takes no revision", async () => {
      const id = await published("English", "Deutsch");
      await changed(id, { title: "Deutsch, neu" }, "de");
      const read = (input: Record<string, unknown>) =>
        get(site.local("ed"), { collection: NEWS, id, ...input });
      const english = await read({});
      expect(english).toMatchObject({
        title: "English",
        _rev: expect.any(String),
      });
      expect(english).not.toHaveProperty("_draft");
      const german = await read({ locale: "de" });
      expect(german).toMatchObject({ title: "Deutsch", _draft: "waiting" });
      expect(german).not.toHaveProperty("_rev");
      expect(await read({ locale: "de", draft: true })).toMatchObject({
        title: "Deutsch, neu",
        _draft: "shown",
      });
      expect(await read({ locale: "en", draft: true })).toMatchObject({
        title: "English",
        _draft: "none",
      });
    });

    it("counts the part every language shares for each of them", async () => {
      const id = await published("Shared", "Geteilt");
      // Changed while reading English, and a value of both.
      await changed(id, { stars: 9 });
      for (const [locale, title] of [
        ["en", "Shared"],
        ["de", "Geteilt"],
      ]) {
        const asked = { collection: NEWS, id, locale };
        const saved = await get(site.local("ed"), asked);
        expect(saved).toMatchObject({ title, stars: 1, _draft: "waiting" });
        expect(saved).not.toHaveProperty("_rev");
        expect(
          await get(site.local("ed"), { ...asked, draft: true })
        ).toMatchObject({ title, stars: 9, _draft: "shown" });
      }
    });

    it("marks an entry taken offline with its changes still waiting", async () => {
      const id = await published("Taken");
      await changed(id, { title: "Taken, changed" });
      await site.t.nextly.unpublish({
        collection: NEWS,
        id,
        locales: ["en"],
        data: { _overwrite: true },
      });
      const read = (input: Record<string, unknown>) =>
        get(site.local("ed"), { collection: NEWS, id, ...input });
      const saved = await read({ status: "all" });
      expect(saved).toMatchObject({ title: "Taken", _draft: "waiting" });
      expect(saved).not.toHaveProperty("_rev");
      expect(await read({ draft: true })).toMatchObject({
        title: "Taken, changed",
        _draft: "shown",
      });
    });

    it("gives no revision where a draft was saved while the entry was read", async () => {
      const reads = [
        ["content.get", "findByID"],
        ["content.list", "find"],
      ] as const;
      for (const [operation, call] of reads) {
        const id = await published("Raced");
        const vi = site.local("vi");
        let raced = false;
        // The draft arrives when the entry has been read, and before anything else is asked.
        const forAccess: Reader["site"]["forAccess"] = access => {
          const { nextly } = vi.site.forAccess(access);
          const read = async (options: never) => {
            const found = await (
              nextly[call] as (given: never) => Promise<unknown>
            ).call(nextly, options);
            if (!raced) await changed(id, { title: "Raced, changed" });
            raced = true;
            return found;
          };
          return { nextly: { [call]: read } as unknown as typeof nextly };
        };
        const answered = await answer<ContentItem & Partial<ListOutput>>(
          { ...vi, site: { forAccess } },
          operation,
          {
            collection: NEWS,
            ...(call === "find"
              ? { where: JSON.stringify({ id: { equals: id } }) }
              : { id }),
          }
        );
        const shown = answered.items?.[0] ?? answered;
        expect(raced).toBe(true);
        expect(shown).toMatchObject({ title: "Raced", _draft: "waiting" });
        expect(shown).not.toHaveProperty("_rev");
      }
    });

    it("gives the revision where the collection keeps no drafts, one left behind or not", async () => {
      const id = await made(site, POSTS, {
        title: "Plain",
        status: "published",
      });
      const ref = {
        scopeKind: "collection" as const,
        scopeSlug: POSTS,
        entryId: id,
      };
      const repo = new VersionsRepository(adapterOf(site.t));
      await repo.upsertWorkingDraft({
        ref,
        locale: null,
        snapshot: { id, title: "Left" },
      });
      expect(await repo.listWorkingDraftLocales(ref)).toEqual([null]);
      // The next save is live here, so the words shown are the ones it builds on.
      const shown = await get(site.local("ed"), { collection: POSTS, id });
      expect(shown).toMatchObject({ title: "Plain", _rev: expect.any(String) });
      expect(shown).not.toHaveProperty("_draft");
    });

    it("says it whatever fields were asked for, and shows only those beside it", async () => {
      const id = await published("Fields");
      await changed(id, { title: "Fields, changed" });
      const read = (input: Record<string, unknown>) =>
        get(site.local("ed"), { collection: NEWS, id, ...input });
      expect(await read({ fields: ["title", "_rev"] })).toEqual({
        title: "Fields",
        _draft: "waiting",
        _note: expect.any(String),
      });
      expect(await read({ fields: ["title", "_rev"], draft: true })).toEqual({
        title: "Fields, changed",
        _rev: expect.any(String),
        _draft: "shown",
        _note: expect.any(String),
      });
      expect(
        await read({ fields: ["body"], richText: "markdown", draft: true })
      ).toMatchObject({ body: "## Soup\n\nHot." });
    });

    it("refuses draft and a status together", async () => {
      const outcome = await site.run(site.local("ed"), "content.get", {
        collection: NEWS,
        id: "any",
        draft: true,
        status: "published",
      });
      if (!NextlyError.is(outcome.error)) throw new Error(outcome.status);
      expect(outcome.error.publicMessage).toContain("leave one of the two out");
    });

    it("lists each entry as saved, and marks those with a draft waiting, on every page", async () => {
      const ids: string[] = [];
      for (const title of ["L1", "L2", "L3", "L4"])
        ids.push(await published(title));
      await changed(ids[0], { title: "L1, changed" });
      await changed(ids[2], { title: "L3, changed" });
      const where = JSON.stringify({ id: { in: ids } });
      const vi = site.local("vi");
      const asked = { collection: NEWS, where, sort: "title" };
      const states = (items: ContentItem[]) =>
        items.map(item => [item.title, item._draft, "_rev" in item]);
      const EXPECTED = [
        ["L1", "waiting", false],
        ["L2", undefined, true],
        ["L3", "waiting", false],
        ["L4", undefined, true],
      ];
      for (const input of [{}, { all: true }, { status: "all" }]) {
        const page = await listed(vi, { ...asked, ...input });
        expect(states(page.items)).toEqual(EXPECTED);
        expect(page._note).toBe(LISTED_WITHOUT_DRAFTS);
      }
      const first = await listed(vi, { ...asked, limit: 2 });
      const second = await listed(vi, {
        ...asked,
        limit: 2,
        after: first.meta.next,
      });
      expect(states([...first.items, ...second.items])).toEqual(EXPECTED);
      expect((await listed(vi, { ...asked, fields: ["title"] })).items).toEqual(
        [
          { title: "L1", _draft: "waiting" },
          { title: "L2" },
          { title: "L3", _draft: "waiting" },
          { title: "L4" },
        ]
      );
      const none = await listed(vi, {
        collection: NEWS,
        where: JSON.stringify({ id: { equals: ids[1] } }),
      });
      expect(none).not.toHaveProperty("_note");

      const lines = (
        list.text as (output: ListOutput, style: object) => readonly string[]
      )(first, { color: false, again: ["news", "list"] });
      expect(lines[0]).not.toContain("_draft");
      expect(lines[2]).toContain("published, draft waiting");
      expect(lines[3]).not.toContain("waiting");
      expect(lines.at(-1)).toContain("get <id> --draft");
    });
  }
);
