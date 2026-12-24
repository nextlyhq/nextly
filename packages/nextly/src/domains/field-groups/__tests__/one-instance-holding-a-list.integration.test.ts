/**
 * The one instance of a field offering several field groups can itself hold a repeatable field of
 * several, with a single row. A waiting change of the document must keep that field a list: read
 * as the row by itself, its text is laid on no row, and its publish hands the save no list to
 * write, which skips the row's edits.
 */
import { afterEach, describe, expect, it } from "vitest";

import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import {
  defineCollection,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  json,
  text,
} from "../../../config";
import { describeEachDialect } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";

import { documentRequests, one, type Doc } from "./helpers/document-requests";

// The layout every installation runs, which keeps a waiting change by part.
perLanguageStorageSuite();

const published = { status: "published" };

describeEachDialect("one instance holding a list of one", dialect => {
  let t: TestNextly | undefined;

  afterEach(async () => {
    await t?.destroy();
    t = undefined;
  });

  async function boot(kind: string) {
    const options = {
      localized: true,
      status: true,
      versions: { drafts: true },
      fields: [
        text({ name: "title" }),
        fieldGroup({ name: "lead", components: ["quote", "note"] }),
      ],
    };
    t = await createTestNextly({
      dialect,
      fieldGroups: [
        defineFieldGroup({
          slug: "quote",
          fields: [
            text({ name: "words" }),
            json({ name: "data" }),
            fieldGroup({
              name: "items",
              components: ["note", "mark"],
              repeatable: true,
            }),
          ],
        }),
        defineFieldGroup({ slug: "note", fields: [text({ name: "words" })] }),
        defineFieldGroup({ slug: "mark", fields: [text({ name: "label" })] }),
      ],
      collections: [defineCollection({ slug: "pages", ...options })],
      singles: [defineSingle({ slug: "home", ...options })],
      localization: { locales: ["en", "de"], defaultLocale: "en" },
    });
    const requests = await documentRequests(t);
    const { send, ok, read, save } = requests;
    const content = (locale: string, stored?: Doc) => {
      const lead = one(stored?.lead);
      const row = one(lead?.items);
      return {
        title: `title ${locale}`,
        lead: {
          ...(lead?.id ? { id: lead.id } : {}),
          _componentType: "quote",
          words: `words ${locale}`,
          items: [
            {
              ...(row?.id ? { id: row.id } : {}),
              _componentType: "note",
              words: `row ${locale}`,
            },
          ],
        },
        ...published,
      };
    };
    let path = "singles/home";
    if (kind === "entry") {
      const { id } = await ok(
        send("POST", "collections/pages/entries", content("en"))
      );
      path = `collections/pages/entries/${String(id)}`;
    } else {
      await ok(save(path, "en", content("en")));
    }
    await ok(save(path, "de", content("de", await read(path, "en"))));
    /** The row's text in a language, live or waiting, and whether the field is still a list. */
    const row = async (locale: string, waiting = false) => {
      const { lead } = await read(path, locale, waiting ? "&draft=1" : "");
      const { items } = one(lead) ?? {};
      return { list: Array.isArray(items), words: one(items)?.words ?? null };
    };
    return { ...requests, path, row };
  }

  describe.each(["entry", "Single"])("of a %s", kind => {
    it("keeps the row's text in a waiting change of another field", async () => {
      const { ok, save, path, row } = await boot(kind);
      await ok(save(path, "en", { title: "waiting" }));
      expect(await row("en", true)).toEqual({ list: true, words: "row en" });
      expect(await row("de", true)).toEqual({ list: true, words: "row de" });
    });

    // An empty id names no instance, as every save reads it: the stored one, whose other language
    // keeps its text through the waiting change and its publish.
    it("keeps the other language's text where a change names the instance by an empty id", async () => {
      const { ok, read, save, publish, path } = await boot(kind);
      const words = async (locale: string, more = "") =>
        one((await read(path, locale, more)).lead)?.words ?? null;
      const { lead } = await read(path, "en", "&draft=1");
      await ok(
        save(path, "en", { lead: { ...one(lead), id: "", words: "words new" } })
      );
      expect(await words("de", "&draft=1")).toBe("words de");
      await ok(publish(path, { locales: "all" }));
      expect(await words("en")).toBe("words new");
      expect(await words("de")).toBe("words de");
    });

    // A value the change names is the change's: only values it doesn't name at all are read as
    // live, and only the instance's own. A JSON value is written as it is sent.
    it("keeps a key a waiting change took out of a JSON value", async () => {
      const { ok, read, save, publish, path } = await boot(kind);
      const like = { _componentType: "note", words: "kept", extra: "gone" };
      const { lead } = await read(path, "en", "&draft=1");
      await ok(save(path, "en", { lead: { ...one(lead), data: like } }));
      await ok(publish(path, { locales: "all" }));
      const { extra: _gone, ...left } = like;
      const { lead: held } = await read(path, "en", "&draft=1");
      await ok(save(path, "en", { lead: { ...one(held), data: left } }));
      const data = async (more = "") =>
        one((await read(path, "en", more)).lead)?.data;
      expect(await data("&draft=1")).toEqual(left);
      await ok(publish(path, { locales: "all" }));
      expect(await data()).toEqual(left);
    });

    it("puts the row's waiting edit live", async () => {
      const { ok, read, save, path, row } = await boot(kind);
      const { lead } = await read(path, "en", "&draft=1");
      const held = one(lead)!;
      await ok(
        save(path, "en", {
          lead: {
            ...held,
            items: [{ ...one(held.items), words: "row new" }],
          },
        })
      );
      expect(await row("en", true)).toEqual({ list: true, words: "row new" });
      await ok(save(path, "en", published));
      expect(await row("en")).toEqual({ list: true, words: "row new" });
      expect(await row("de")).toEqual({ list: true, words: "row de" });
    });
  });
});
