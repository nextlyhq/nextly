/**
 * A save that takes its language down puts nothing of the held shared part live. One that also
 * sends back a group every language shares, holding a waiting note, is refused and asked for in
 * two steps, its writer reading the note or not, and the live note and the held one stay as they
 * are; the language taken down on its own goes down and leaves both as they are too. Entries and
 * Singles, on per-language storage, where each language keeps its own status.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterAll, beforeAll, expect, it } from "vitest";

import { superAdminUser } from "../../../__tests__/fixtures/permission-holders";
import { defineCollection, defineSingle, group, text } from "../../../config";
import { describeEachDialect } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";

import { documentRequests, type Doc } from "./helpers/document-requests";

const MAKER = "lhs-maker";
const WRITER = "lhs-writer";

const shape = {
  localized: true,
  status: true,
  versions: { drafts: true },
  fields: [
    text({ name: "title" }),
    group({
      name: "box",
      localized: false,
      fields: [
        text({ name: "words" }),
        text({
          name: "note",
          access: {
            read: ({ user }: { user?: { id?: string } | null }) =>
              user?.id !== WRITER,
          },
        }),
      ],
    }),
  ],
};

describeEachDialect("a language taken down, per-language storage", dialect => {
  let t: TestNextly;

  beforeAll(async () => {
    t = await createTestNextly({
      dialect,
      perLanguageStorage: true,
      localization: { locales: ["en", "fr", "de"], defaultLocale: "en" },
      collections: [defineCollection({ slug: "lhs_pages", ...shape })],
      singles: [defineSingle({ slug: "lhs_home", ...shape })],
    });
    for (const person of [MAKER, WRITER]) await superAdminUser(t, person);
  }, 120_000);

  afterAll(async () => {
    await t?.destroy();
  });

  it.each(["an entry", "a Single"])(
    "leaves the live and the held note of a shared group as they are, taken down with the group and on its own, on %s",
    async holder => {
      const maker = await documentRequests(t, MAKER);
      const writer = await documentRequests(t, WRITER);
      const live = {
        title: "en",
        status: "published",
        box: { words: "w", note: "live" },
      };
      let path = "singles/lhs_home";
      if (holder === "an entry") {
        const { id } = await maker.ok(
          maker.send("POST", "collections/lhs_pages/entries?locale=en", live)
        );
        path = `collections/lhs_pages/entries/${String(id)}`;
      } else {
        await maker.ok(maker.save(path, "en", live));
      }
      for (const locale of ["fr", "de"]) {
        await maker.ok(
          maker.save(path, locale, { title: locale, status: "published" })
        );
      }
      await maker.ok(
        maker.save(path, "en", { box: { words: "w", note: "held" } })
      );
      const noteOf = (doc: Doc) => (doc.box as Doc).note;
      const notes = async () => ({
        live: noteOf(await maker.read(path, "en")),
        held: noteOf(await maker.read(path, "en", "&draft=1")),
      });
      // POPULATION CONTROL: another note waits, which the writer is not shown.
      expect(await notes()).toEqual({ live: "live", held: "held" });
      const shown = (await writer.read(path, "de", "&draft=1")).box;
      expect(shown).not.toHaveProperty("note");

      const isLive = async () =>
        (await maker.send("GET", `${path}?locale=de&fallback-locale=none`))
          .status < 300;
      const both = await writer.save(path, "de", {
        title: "de two",
        box: shown,
        status: "draft",
      });
      expect(await notes()).toEqual({ live: "live", held: "held" });
      expect(both.json).toMatchObject({ error: { code: "CONFLICT" } });
      expect(await isLive()).toBe(true);

      await writer.ok(
        writer.save(path, "de", { title: "de two", status: "draft" })
      );
      expect(await notes()).toEqual({ live: "live", held: "held" });
      expect(await isLive()).toBe(false);
    }
  );
});
