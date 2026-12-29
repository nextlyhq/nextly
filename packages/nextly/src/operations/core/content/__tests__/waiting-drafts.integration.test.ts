/**
 * What `content.get` and `content.list` say of an entry whose published words have a draft
 * waiting beside them, and which words the revision they give belongs to.
 *
 * - a read that could show the draft and doesn't gives no revision, and says that one is waiting;
 * - with `draft` a person who may change the entry is shown the draft and its revision, and a save
 *   made with it keeps what the draft held;
 * - somebody the read by ID shows no draft gets the whole answer they get where none is waiting:
 *   without the right to change or publish, limited to a filter, by a key without that right, and
 *   without an account; in `get` and `list`, with `draft` and without;
 * - an entry is read a second time only where a draft is waiting;
 * - with no draft waiting, or one waiting in another language only, the revision is there;
 * - a draft saved while the entry is read costs that read its revision;
 * - a list marks those entries alone, on every page, whatever fields were asked for;
 * - a field kept from the person stays kept in the draft.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { recordStatements } from "../../../../__tests__/helpers/record-statements";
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
  LETTERS,
  made,
  NEWS,
  POSTS,
  richTextOf,
  type ContentSite,
  type Reader,
} from "./content-site";

// Changes kept by part, as every installation keeps them.
perLanguageStorageSuite();

const [list, one] = CONTENT_OPERATIONS;
const PLAIN = { color: false, again: ["news", "list"] };
/** The lines each prints on a terminal. */
const listLines = (output: ListOutput) =>
  (list.text as (output: ListOutput, style: object) => readonly string[])(
    output,
    PLAIN
  );
const getLines = (output: ContentItem) =>
  (one.text as (output: ContentItem, style: object) => readonly string[])(
    output,
    PLAIN
  );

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

    /** What `read` answers where the site finds no draft waiting. */
    async function asIfNoneWaited<T>(read: () => Promise<T>): Promise<T> {
      const versions = site.t.getService("versionsService");
      const none = vi
        .spyOn(versions, "pendingChangeLocales")
        .mockResolvedValue(new Map());
      try {
        const answered = await read();
        expect(none).toHaveBeenCalled();
        return answered;
      } finally {
        none.mockRestore();
      }
    }

    /**
     * Every answer `reader` gets of the entry is the same before `change` leaves a draft waiting
     * and after it, `_rev` compared by where it stands; and `_rev` too is what the reader gets
     * where the site finds no draft.
     */
    async function answersAlike(
      reader: Reader,
      collection: string,
      id: string,
      change: () => Promise<void>
    ): Promise<void> {
      const one = { collection, id };
      const where = JSON.stringify({ id: { equals: id } });
      const answers = async () => ({
        gotten: await get(reader, one),
        drafted: await get(reader, { ...one, draft: true }),
        chosen: await get(reader, { ...one, fields: ["title", "_rev"] }),
        listed: await listed(reader, { collection, where }),
      });
      const before = await answers();
      expect(before.gotten._rev).toEqual(expect.any(String));
      await change();
      expect(
        await site.t.nextly.findByID({
          collection,
          id,
          draft: true,
          status: "all",
        })
      ).toMatchObject({ _isWorkingDraft: true });
      const after = await answers();
      expect(after).toEqual(await asIfNoneWaited(answers));
      const text = (given: typeof before) =>
        JSON.stringify(given).replaceAll(
          JSON.stringify(given.gotten._rev),
          '"rev"'
        );
      expect(text(after)).toBe(text(before));
      expect(after.gotten).not.toHaveProperty("_draft");
      expect(after.listed).not.toHaveProperty("_note");
      const lines = (given: typeof before) => [
        ...getLines(given.gotten).filter(line => !line.startsWith("_rev")),
        ...getLines(given.drafted).filter(line => !line.startsWith("_rev")),
        ...listLines(given.listed),
      ];
      expect(lines(after)).toEqual(lines(before));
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
        for (const who of ["ada", "ed"] as const) {
          const before = await get(await as(who), asked);
          expect(before).toMatchObject({ title: "Spring" });
          expect(before._rev).toEqual(expect.any(String));
          expect(before).not.toHaveProperty("_draft");
          expect(before).not.toHaveProperty("_note");
        }
        await changed(id, { title: "Spring, changed" });
        for (const who of ["ada", "ed"] as const) {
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

      it("answers somebody who can't be shown it as where none is waiting", async () => {
        const id = await published("Autumn");
        await answersAlike(await as("vi"), NEWS, id, () =>
          changed(id, { title: "Autumn, changed" })
        );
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
        const now = await get(await as("ed"), asked);
        expect(now).toMatchObject({ headline: "Open", _draft: "waiting" });
        expect(now).not.toHaveProperty("_rev");
        expect(
          await get(await as("ed"), { ...asked, draft: true })
        ).toMatchObject({
          headline: "Closed",
          _draft: "shown",
          _rev: expect.any(String),
        });
        expect(
          await get(await as("ed"), {
            ...asked,
            draft: true,
            fields: ["headline"],
          })
        ).toEqual({
          headline: "Closed",
          _draft: "shown",
          _note: expect.any(String),
        });
        const viewer = await as("vi");
        const unmarked = () =>
          Promise.all([
            get(viewer, asked),
            get(viewer, { ...asked, draft: true }),
          ]);
        const withDraft = await unmarked();
        expect(withDraft[0]).toMatchObject({
          headline: "Open",
          _rev: expect.any(String),
        });
        expect(withDraft).toEqual(await asIfNoneWaited(unmarked));
      });
    });

    /** A published letter of `author`'s, and what leaves a draft of it waiting. */
    async function letter(author: string) {
      const id = await made(site, LETTERS, {
        title: "Letter",
        author,
        status: "published",
      });
      const change = async () => {
        await site.t.nextly.update({
          collection: LETTERS,
          id,
          data: { title: "Letter, changed", _overwrite: true },
        });
      };
      return { id, change };
    }

    it("answers a reader limited to a filter as where none is waiting, whatever they may change", async () => {
      const { id, change } = await letter("ed");
      await answersAlike(site.local("ed"), LETTERS, id, change);
    });

    it("answers a visitor as where none is waiting", async () => {
      const { id, change } = await letter("ed");
      const visitor: Reader = {
        ...site.local("vi"),
        site: {
          forAccess: () => ({ nextly: new Nextly({ overrideAccess: false }) }),
        },
      };
      await answersAlike(visitor, LETTERS, id, change);
    });

    it("tells a key of the draft by the key's own rights, not its owner's", async () => {
      const keyed = (name: string, ...rights: string[]) =>
        site.key(
          name,
          rights.map((right): [string, string] => [right, NEWS])
        );
      const id = await published("Winter");
      await answersAlike(await keyed("reads-news", "read"), NEWS, id, () =>
        changed(id, { title: "Winter, changed" })
      );
      for (const right of ["update", "publish"]) {
        const key = await keyed(`${right}s-news`, "read", right);
        const told = await get(key, { collection: NEWS, id });
        expect(told).toMatchObject({ title: "Winter", _draft: "waiting" });
        expect(told).not.toHaveProperty("_rev");
        expect(
          await get(key, { collection: NEWS, id, draft: true })
        ).toMatchObject({ title: "Winter, changed", _draft: "shown" });
      }
    });

    it("reads an entry once where no draft is waiting, and asks one thing more", async () => {
      const id = await published("Counted");
      const asked = { collection: NEWS, id };
      const reader = site.local("ed");
      const counted = async (run: () => Promise<unknown>) => {
        // The first run fills what is kept between reads.
        await run();
        const recorder = await recordStatements(adapterOf(site.t), dialect);
        try {
          await run();
          return recorder.statements.length;
        } finally {
          recorder.uninstall();
        }
      };
      const plain = await counted(() =>
        asIfNoneWaited(() => get(reader, asked))
      );
      expect(await counted(() => get(reader, asked))).toBe(plain + 1);
      await changed(id, { title: "Counted, changed" });
      expect(await counted(() => get(reader, asked))).toBeGreaterThan(
        plain + 1
      );
    });

    it("says so where a draft was asked for and none is waiting", async () => {
      const id = await published("Alone");
      expect(
        await get(site.local("ed"), { collection: NEWS, id, draft: true })
      ).toMatchObject({
        title: "Alone",
        status: "published",
        _draft: "none",
        _note: expect.stringContaining("There is no draft to show"),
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
        const ed = site.local("ed");
        let raced = false;
        // The draft arrives when the entry has been read, and before anything else is asked.
        const forAccess: Reader["site"]["forAccess"] = access => {
          const { nextly } = ed.site.forAccess(access);
          const read = async (options: never) => {
            const found = await (
              nextly[call] as (given: never) => Promise<unknown>
            ).call(nextly, options);
            if (!raced) await changed(id, { title: "Raced, changed" });
            raced = true;
            return found;
          };
          const findByID = nextly.findByID.bind(nextly);
          return {
            nextly: { findByID, [call]: read } as unknown as typeof nextly,
          };
        };
        const answered = await answer<ContentItem & Partial<ListOutput>>(
          { ...ed, site: { forAccess } },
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
      const reader = site.local("ed");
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
        const page = await listed(reader, { ...asked, ...input });
        expect(states(page.items)).toEqual(EXPECTED);
        expect(page._note).toBe(LISTED_WITHOUT_DRAFTS);
      }
      const first = await listed(reader, { ...asked, limit: 2 });
      const second = await listed(reader, {
        ...asked,
        limit: 2,
        after: first.meta.next,
      });
      expect(states([...first.items, ...second.items])).toEqual(EXPECTED);
      expect(
        (await listed(reader, { ...asked, fields: ["title"] })).items
      ).toEqual([
        { title: "L1", _draft: "waiting" },
        { title: "L2" },
        { title: "L3", _draft: "waiting" },
        { title: "L4" },
      ]);
      const none = await listed(reader, {
        collection: NEWS,
        where: JSON.stringify({ id: { equals: ids[1] } }),
      });
      expect(none).not.toHaveProperty("_note");

      const lines = listLines(first);
      expect(lines[0]).not.toContain("_draft");
      expect(lines[2]).toContain("published, draft waiting");
      expect(lines[3]).not.toContain("waiting");
      expect(lines.at(-1)).toContain("get <id> --draft");
    });
  }
);
