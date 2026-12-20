/**
 * A field offering several field groups keeps the one it holds, in every language, whichever way
 * the document is saved and published.
 *
 * A read gives that one instance in a list; the form sends the instance itself. A write or a
 * publish that takes only the second for an instance stores nothing for the first and answers
 * with a success. Each case reads every language back by itself, with no other language's text
 * filling in, and a field of one field group is the control.
 */
// Set before the harness boots: signing API keys reads it once.
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import {
  defineCollection,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  group,
  number,
  repeater,
  repeater,
  text,
} from "../../../config";
import { createAdapter } from "../../../database/factory";
import { describeEachDialect } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";

import { documentRequests, one, type Doc } from "./helpers/document-requests";

// The layout every installation runs.
perLanguageStorageSuite();

const LOCALES = ["en", "de"] as const;
const published = { status: "published" };

const hero = (heading: string): Doc => ({ _componentType: "hero", heading });

describeEachDialect("one instance of several field groups", dialect => {
  let t: TestNextly | undefined;

  afterEach(async () => {
    await t?.destroy();
    t = undefined;
  });

  async function boot() {
    const fields = [
      text({ name: "title" }),
      fieldGroup({ name: "lead", components: ["hero", "quote"] }),
      fieldGroup({ name: "fixed", component: "hero" }),
      fieldGroup({ name: "panel", component: "card" }),
      repeater({
        name: "stack",
        fields: [fieldGroup({ name: "fixed", component: "hero" })],
      }),
    ];
    const options = {
      localized: true,
      status: true,
      versions: { drafts: true },
      fields,
    };
    t = await createTestNextly({
      dialect,
      fieldGroups: [
        defineFieldGroup({
          slug: "hero",
          fields: [
            text({ name: "heading" }),
            number({ name: "size", localized: false }),
          ],
        }),
        defineFieldGroup({ slug: "quote", fields: [text({ name: "words" })] }),
        defineFieldGroup({
          slug: "card",
          fields: [
            text({ name: "note" }),
            fieldGroup({ name: "lead", components: ["hero", "quote"] }),
            fieldGroup({ name: "fixed", component: "hero" }),
          ],
        }),
      ],
      collections: [defineCollection({ slug: "pages", ...options })],
      singles: [defineSingle({ slug: "home", ...options })],
      localization: { locales: [...LOCALES], defaultLocale: "en" },
    });
    const requests = await documentRequests(t);
    const { send, ok, read, save } = requests;

    /** The document live in both languages, each with its own text; its path. */
    const liveDocument = async (kind: string): Promise<string> => {
      const content = (locale: string, stored: Doc = {}) => {
        const panel = one(stored.panel);
        const own = (value: unknown) => {
          const id = one(value)?.id;
          return id === undefined ? {} : { id };
        };
        return {
          title: `title ${locale}`,
          lead: { ...own(stored.lead), ...hero(`lead ${locale}`) },
          fixed: { ...own(stored.fixed), heading: `fixed ${locale}` },
          panel: {
            ...own(stored.panel),
            note: `note ${locale}`,
            lead: { ...own(panel?.lead), ...hero(`inside ${locale}`) },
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
      expect(await texts(path)).toEqual(whole());
      return path;
    };

    /** What a language shows, live unless `more` asks for the change held. */
    const shown = async (path: string, locale: string, more = "") => {
      const doc = await read(path, locale, more);
      return {
        title: doc.title,
        lead: one(doc.lead)?.heading,
        fixed: one(doc.fixed)?.heading,
        inside: one(one(doc.panel)?.lead)?.heading,
      };
    };
    const texts = async (path: string) => ({
      en: await shown(path, "en"),
      de: await shown(path, "de"),
    });
    return { ...requests, shown, texts, liveDocument };
  }

  /** Every text in its place, with what a case changed over it. */
  const whole = (changed: { en?: Doc; de?: Doc } = {}) => {
    const of = (locale: string) => ({
      title: `title ${locale}`,
      lead: `lead ${locale}`,
      fixed: `fixed ${locale}`,
      inside: `inside ${locale}`,
    });
    return {
      en: { ...of("en"), ...changed.en },
      de: { ...of("de"), ...changed.de },
    };
  };
  /** A read as the form sends it back: each instance itself, with a new title. */
  const asTheForm = (doc: Doc, title: string): Doc => ({
    title,
    lead: one(doc.lead),
    fixed: doc.fixed,
    panel: { ...one(doc.panel), lead: one(one(doc.panel)?.lead) },
  });

  describe.each(["entry", "Single"])("of a %s", kind => {
    it.each([
      ["its language alone", [{ locales: ["en"], shared: false }]],
      [
        "the shared fields, then its language",
        [
          { locales: [], shared: true },
          { locales: ["en"], shared: true },
        ],
      ],
      [
        "its language, then the shared fields",
        [
          { locales: ["en"], shared: false },
          { locales: [], shared: true },
        ],
      ],
      ["every language", [{ locales: "all" }]],
    ] as [string, Doc[]][])(
      "goes live whole, published by %s",
      async (_way, steps) => {
        const { ok, read, save, publish, texts, liveDocument } = await boot();
        const path = await liveDocument(kind);
        const held = await read(path, "en", "&draft=1");
        await ok(save(path, "en", asTheForm(held, "new")));
        for (const step of steps) {
          // A part nothing waits in has nothing to publish: what is live is the judge.
          await publish(path, step);
        }
        expect(await texts(path)).toEqual(whole({ en: { title: "new" } }));
      }
    );

    // Broken by taking what the live read gives, a list, for a value without text: the other
    // language then looked empty, its publish stored it so, and the next publish of the first
    // language, by its status alone, took the instance out of both.
    it.each([
      ["en", "de"],
      ["de", "en"],
    ] as const)(
      "keeps every text while the title waits in %s and %s is edited and published",
      async (first, second) => {
        const { ok, read, save, shown, texts, liveDocument } = await boot();
        const path = await liveDocument(kind);
        const before = await read(path, first, "&draft=1");
        await ok(save(path, first, asTheForm(before, "new")));

        expect(await shown(path, second, "&draft=1")).toEqual(whole()[second]);
        expect(await shown(path, first, "&draft=1")).toEqual(
          whole({ [first]: { title: "new" } })[first]
        );

        const other = await read(path, second, "&draft=1");
        await ok(save(path, second, asTheForm(other, "second")));
        await ok(save(path, second, published));
        expect(await texts(path)).toEqual(
          whole({ [second]: { title: "second" } })
        );

        await ok(save(path, first, published));
        expect(await texts(path)).toEqual(
          whole({ [first]: { title: "new" }, [second]: { title: "second" } })
        );
      }
    );

    // The shared part goes live first and leaves the language's own behind: its text still waits
    // in the instance, and its own publish is judged against what the first one put live.
    it.each([
      ["its text alone", {}, null],
      ["its text and its shared number", { size: 7 }, 7],
    ] as [string, Doc, unknown][])(
      "keeps %s waiting while the shared fields are published alone",
      async (_what, shared, size) => {
        const { ok, read, save, publish, shown, texts, liveDocument } =
          await boot();
        const path = await liveDocument(kind);
        const held = asTheForm(await read(path, "en", "&draft=1"), "new");
        const lead = { ...(held.lead as Doc), heading: "held", ...shared };
        await ok(save(path, "en", { ...held, lead }));
        await ok(publish(path, { locales: [], shared: true }));

        expect(await shown(path, "en", "&draft=1")).toEqual(
          whole({ en: { title: "new", lead: "held" } }).en
        );
        await ok(publish(path, { locales: ["en"], shared: true }));
        expect(await texts(path)).toEqual(
          whole({ en: { title: "new", lead: "held" } })
        );
        expect(one((await read(path, "de")).lead)?.size ?? null).toBe(size);
      }
    );

    it("is stored whole when a read is sent back as it came", async () => {
      const { ok, read, save, texts, liveDocument } = await boot();
      const path = await liveDocument(kind);
      const { lead, panel } = await read(path, "en");
      // What makes this case one: the read gives the instance in a list.
      expect(Array.isArray(lead)).toBe(true);
      await ok(save(path, "en", { title: "new", lead, panel, ...published }));
      expect(await texts(path)).toEqual(whole({ en: { title: "new" } }));
    });

    it("comes back with a restored version, in both languages", async () => {
      const { ok, read, save, publish, restore, texts, liveDocument } =
        await boot();
      const path = await liveDocument(kind);
      for (const locale of LOCALES) {
        const doc = await read(path, locale);
        const lead = { ...one(doc.lead), heading: "later" };
        await ok(save(path, locale, { lead, ...published }));
      }
      for (const locale of LOCALES) {
        await ok(
          restore(
            path,
            locale,
            ({ lead }) => one(lead)?.heading === `lead ${locale}`
          )
        );
      }
      await ok(publish(path, { locales: "all" }));
      expect(await texts(path)).toEqual(whole());
    });

    it.each([
      ["nothing", null],
      ["an empty list, as a read gives none", []],
    ])("is emptied on purpose by %s", async (_what, lead) => {
      const { ok, save, texts, liveDocument } = await boot();
      const path = await liveDocument(kind);
      await ok(save(path, "en", { lead, ...published }));
      expect(await texts(path)).toEqual(
        whole({ en: { lead: undefined }, de: { lead: undefined } })
      );
    });

    it.each([
      ["two instances", [hero("a"), hero("b")]],
      ["an instance of no kind", { heading: "a" }],
      ["an instance of no kind, in a list", [{ heading: "a" }]],
      [
        "an instance of a kind the field doesn't offer",
        { _componentType: "card", note: "a" },
      ],
      ["a text", "a"],
    ])(
      "refuses %s, naming the field, and keeps what is stored",
      async (_what, lead) => {
        const { save, texts, liveDocument } = await boot();
        const path = await liveDocument(kind);
        const { status, json } = await save(path, "en", {
          title: "new",
          lead,
          ...published,
        });
        expect(status, JSON.stringify(json)).toBe(400);
        expect(JSON.stringify(json)).toContain('"lead');
        expect(await texts(path)).toEqual(whole());
      }
    );

    // A field of one field group, wherever it sits: taken for an instance, a text would end in an
    // error of the server's own.
    it.each([
      ["the document", { fixed: "a" }, "fixed"],
      ["another instance", { panel: { fixed: "a" } }, "fixed"],
      ["a row", { stack: [{ fixed: "a" }] }, "stack[0].fixed"],
    ])(
      "refuses a text for a field of one field group on %s",
      async (_where, sent, named) => {
        const { save, texts, liveDocument } = await boot();
        const path = await liveDocument(kind);
        const { status, json } = await save(path, "en", {
          title: "new",
          ...sent,
          ...published,
        });
        expect(status, JSON.stringify(json)).toBe(400);
        expect(JSON.stringify(json)).toContain(`${named} must be an object`);
        expect(await texts(path)).toEqual(whole());
      }
    );
  });

  // Sent without its id, an instance of the stored one's kind is the stored one: a new one in its
  // place would take every other language's text with the one it replaced.
  describe.each(["entry", "Single"])("sent without its id, of a %s", kind => {
    it("keeps the other language's text where its kind stays", async () => {
      const { ok, save, texts, liveDocument } = await boot();
      const path = await liveDocument(kind);
      await ok(save(path, "en", { lead: hero("new"), ...published }));
      expect(await texts(path)).toEqual(whole({ en: { lead: "new" } }));
    });

    it("is a new one where its kind changes", async () => {
      const { ok, read, save, liveDocument } = await boot();
      const path = await liveDocument(kind);
      const quote = { _componentType: "quote", words: "new" };
      await ok(save(path, "en", { lead: quote, ...published }));
      expect(one((await read(path, "en")).lead)).toMatchObject(quote);
      expect(one((await read(path, "de")).lead)).toMatchObject({
        _componentType: "quote",
        words: null,
      });
    });
  });

  it("is in a new entry created with what a read gives, and in a duplicate", async () => {
    const { send, ok, read, shown, liveDocument } = await boot();
    const path = await liveDocument("entry");
    const { title, lead, fixed, panel } = await read(path, "en");
    // A new entry's instances are its own: what is sent names none of the stored ones.
    const withoutIds = JSON.parse(
      JSON.stringify({ title, lead, fixed, panel }),
      (key, value: unknown) => (key === "id" ? undefined : value)
    ) as Doc;
    const created = await ok(
      send("POST", "collections/pages/entries", { ...withoutIds, ...published })
    );
    expect(
      await shown(`collections/pages/entries/${String(created.id)}`, "en")
    ).toEqual(whole().en);

    const copy = await ok(send("POST", `${path}/duplicate`, {}));
    expect(
      await shown(
        `collections/pages/entries/${String(copy.id)}`,
        "en",
        "&draft=1"
      )
    ).toMatchObject({
      lead: "lead en",
      fixed: "fixed en",
      inside: "inside en",
    });
  });

  // Inside another field group, at whatever depth, the instance is stored in a table of its own as
  // one at the top is. A save that sends the read back, the title alone changed in it, is what the
  // admin makes of every visit; one such save must leave it as whole as the next.
  describe.each([
    ["with drafts", { status: true, versions: { drafts: true } }],
    ["without drafts", {}],
  ])("inside other field groups, %s", (_what, options) => {
    const inner = (words: string) => [
      { _componentType: "hero", heading: words },
    ];
    const PLACES: [string, Doc, (doc: Doc) => unknown][] = [
      [
        "in a field group",
        { panel: { lead: inner("deep") } },
        doc => one(doc.panel)?.lead,
      ],
      [
        "in one of several",
        { lead: [{ _componentType: "card", lead: inner("deep") }] },
        doc => one(doc.lead)?.lead,
      ],
      [
        "in a repeatable one's rows",
        { panels: [{ note: "n", lead: inner("deep") }] },
        doc => one(doc.panels)?.lead,
      ],
      [
        "in a list of several",
        {
          blocks: [
            { _componentType: "hero", heading: "first" },
            { _componentType: "card", lead: inner("deep") },
          ],
        },
        doc => one((doc.blocks as Doc[])[1])?.lead,
      ],
      // The controls: held inline in their container, they were never lost.
      [
        "in a group",
        { box: { lead: { _componentType: "hero", heading: "deep" } } },
        doc => one(doc.box)?.lead,
      ],
      [
        "in a repeater's rows",
        { items: [{ lead: { _componentType: "hero", heading: "deep" } }] },
        doc => one(doc.items)?.lead,
      ],
    ];

    it.each(PLACES)(
      "stays whole %s through three saves of the title",
      async (_where, content, at) => {
        const lead = () =>
          fieldGroup({ name: "lead", components: ["hero", "card"] });
        t = await createTestNextly({
          dialect,
          fieldGroups: [
            defineFieldGroup({
              slug: "hero",
              fields: [text({ name: "heading" })],
            }),
            defineFieldGroup({
              slug: "card",
              fields: [
                text({ name: "note" }),
                fieldGroup({ name: "lead", components: ["hero"] }),
              ],
            }),
          ],
          collections: [
            defineCollection({
              slug: "pages",
              ...options,
              fields: [
                text({ name: "title" }),
                lead(),
                fieldGroup({ name: "panel", component: "card" }),
                fieldGroup({
                  name: "panels",
                  component: "card",
                  repeatable: true,
                }),
                fieldGroup({
                  name: "blocks",
                  components: ["hero", "card"],
                  repeatable: true,
                }),
                group({ name: "box", fields: [lead()] }),
                repeater({ name: "items", fields: [lead()] }),
              ],
            }),
          ],
          localization: { locales: [...LOCALES], defaultLocale: "en" },
        });
        const { send, ok, read, save } = await documentRequests(t);
        const live = "status" in options ? published : {};
        const { id } = await ok(
          send("POST", "collections/pages/entries", {
            title: "Zero",
            ...content,
            ...live,
          })
        );
        const path = `collections/pages/entries/${String(id)}`;
        const deep = (doc: Doc) => one(at(doc))?.heading;
        expect(deep(await read(path, "en"))).toBe("deep");
        for (const title of ["One", "Two", "Three"]) {
          const held = await read(path, "en", "&draft=1");
          const names = Object.keys(content);
          const sent = Object.fromEntries(
            names.map(name => [name, held[name]])
          );
          await ok(save(path, "en", { title, ...sent }));
          if ("status" in options) {
            expect(deep(await read(path, "en", "&draft=1"))).toBe("deep");
            await ok(save(path, "en", published));
          }
          const now = await read(path, "en");
          expect({ title: now.title, deep: deep(now) }).toEqual({
            title,
            deep: "deep",
          });
        }
      }
    );
  });
});

// The site's list of field groups can shrink under stored content. A read then gives such a field
// as empty, and the form sends it back so; neither may delete what may be offered again. One
// database booted twice with another config, which the decision doesn't depend on: SQLite alone.
describe("an instance of a field group its field no longer offers", () => {
  let dir: string;
  let t: TestNextly | undefined;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "nextly-offered-once-"));
  });
  afterEach(async () => {
    await t?.destroy();
    t = undefined;
    rmSync(dir, { recursive: true, force: true });
  });

  async function boot(offered: string[]) {
    await t?.destroy();
    const group1 = (slug: string) =>
      defineFieldGroup({ slug, fields: [text({ name: "heading" })] });
    t = await createTestNextly({
      adapter: await createAdapter({
        type: "sqlite",
        url: `file:${join(dir, "site.db")}`,
      }),
      fieldGroups: ["hero", "quote", "card"].map(group1),
      collections: [
        defineCollection({
          slug: "pages",
          fields: [
            text({ name: "title" }),
            fieldGroup({ name: "lead", components: offered }),
          ],
        }),
      ],
    });
    return t;
  }

  it.each([
    ["nothing, as the form sends it", () => null],
    ["an empty list, as it was read", () => []],
    [
      "itself, as a version holds it",
      (id: string) => ({ id, _componentType: "quote", heading: "kept" }),
    ],
  ])("stays stored when the field is sent %s", async (_what, lead) => {
    const trusted = { overrideAccess: true } as const;
    const first = await boot(["hero", "quote"]);
    const { item } = await first.nextly.create({
      collection: "pages",
      data: {
        title: "One",
        lead: { _componentType: "quote", heading: "kept" },
      },
      ...trusted,
    });
    const id = String(item.id);
    const pageIn = async (site: TestNextly) => {
      const read = (await site.nextly.findByID({
        collection: "pages",
        id,
        ...trusted,
      })) as Doc;
      return (read.item ?? read) as Doc;
    };
    const stored = one((await pageIn(first)).lead)?.id as string;
    expect(stored).toEqual(expect.any(String));

    const later = await boot(["hero", "card"]);
    await later.nextly.update({
      collection: "pages",
      id,
      data: { title: "Two", lead: lead(stored), _overwrite: true },
      ...trusted,
    });

    const again = await boot(["hero", "quote"]);
    const page = await pageIn(again);
    expect(page.title).toBe("Two");
    expect(one(page.lead)).toMatchObject({ id: stored, heading: "kept" });
  });
});
