/**
 * Whom a read shows the change waiting on a published document: exactly those whose save in the
 * language read would be let through.
 *
 * An update rule may answer by language, or with a filter on a translated field, and a read falls
 * back to other languages where a save does not. So every row reads the document and then saves
 * it, as the same person in the same language, and the two answers are held to each other rather
 * than to an expectation of the read alone.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  grantTo,
  userWhoMay,
} from "../../../__tests__/fixtures/permission-holders";
import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import {
  defineCollection,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  text,
} from "../../../config";
import { describeEachDialect } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";
import type { AccessRuleContext } from "../../../shared/types/access";
import { seedLiveAuthor } from "../../releases/__tests__/helpers/live-author";
import { keyHolding, rest } from "../../releases/__tests__/helpers/rest-key";

import { VERSIONS_TABLE } from "../../../schemas/versions/types";
import { forgetCompanionReadiness } from "../../i18n/runtime/companion-readiness";
import { workingDraftKey } from "../working-draft-key";

// Written for per-language storage, as every installation runs it (`storage-layout`).
perLanguageStorageSuite();

type Doc = Record<string, unknown>;

const EDITOR = "draftshown-editor";
/** May publish German, or English, and update nothing. */
const PUBLISHER = "draftshown-publisher";
const CARD = "draftshown_card";
const LIVE = { en: "live en", de: "live de" } as const;
const WAITING = { en: "waiting en", de: "waiting de" } as const;
type Language = keyof typeof LIVE;

/** Rules answering yes or no, which a collection and a Single both take. */
const ANSWERS = {
  "German alone": ({ locales }: AccessRuleContext) =>
    locales.length > 0 && locales.every(locale => locale === "de"),
  "English alone": ({ locales }: AccessRuleContext) =>
    locales.length > 0 && locales.every(locale => locale === "en"),
  "whatever takes in English": ({ locales }: AccessRuleContext) =>
    locales.includes("en"),
  everyone: () => true,
  "no one": () => false,
};
/** Rules answering a filter on the entry's own values, which a collection alone takes. */
const FILTERS = {
  "a region of one's own": ({ user }: AccessRuleContext) => ({
    region: { equals: user?.id ?? "" },
  }),
  "no region": () => ({ region: { exists: false } }),
  /** The rule of the collection whose translations table a case takes away. */
  "a region, its table taken away": ({ user }: AccessRuleContext) => ({
    region: { equals: user?.id ?? "" },
  }),
  "a card of one's own": ({ user }: AccessRuleContext) => ({
    "card.owner": { equals: user?.id ?? "" },
  }),
  "an area of one's own": ({ user }: AccessRuleContext) => ({
    area: { equals: user?.id ?? "" },
  }),
};

/** Short: MySQL takes a table's name and `_ibfk_1`, its key's, in 64 characters. */
const slugOf = (kind: "entry" | "single", rule: string) =>
  `shown_${kind}_${rule.replace(/[^A-Za-z]+/g, "_").toLowerCase()}`;

const KINDS = ["entry", "single"] as const;
const publishing = (rule: string) => `published by ${rule}`;

const localization = { locales: ["en", "de"], defaultLocale: "en" };
const kept = (update: unknown, publish?: unknown) => ({
  status: true,
  localized: true,
  versions: { drafts: true },
  access: { read: () => true, update, ...(publish ? { publish } : {}) },
  fields: [
    text({ name: "title" }),
    text({ name: "body" }),
    text({ name: "region" }),
    text({ name: "area", localized: false }),
    fieldGroup({ name: "card", component: CARD }),
  ],
});

/** Rules of who may publish, on documents their publisher may not update. */
const PUBLISHES = ["German alone", "English alone", "everyone"] as const;

describeEachDialect("a waiting change and who may save it", dialect => {
  let t: TestNextly;
  const editor = { overrideAccess: false, user: { id: EDITOR, roles: [] } };
  const trusted = { overrideAccess: true };

  beforeAll(async () => {
    const collections = { ...ANSWERS, ...FILTERS };
    t = await createTestNextly({
      dialect,
      localization,
      fieldGroups: [
        defineFieldGroup({ slug: CARD, fields: [text({ name: "owner" })] }),
      ],
      collections: [
        ...Object.entries(collections).map(([rule, update]) =>
          defineCollection({
            slug: slugOf("entry", rule),
            ...kept(update),
          } as never)
        ),
        ...PUBLISHES.map(rule =>
          defineCollection({
            slug: slugOf("entry", publishing(rule)),
            ...kept(() => false, ANSWERS[rule]),
          } as never)
        ),
      ],
      singles: [
        ...Object.entries(ANSWERS).map(([rule, update]) =>
          defineSingle({
            slug: slugOf("single", rule),
            ...kept(update),
          } as never)
        ),
        ...PUBLISHES.map(rule =>
          defineSingle({
            slug: slugOf("single", publishing(rule)),
            ...kept(() => false, ANSWERS[rule]),
          } as never)
        ),
      ],
    });
    // The first account is the install's administrator, whom no rule binds.
    await seedLiveAuthor(t);
    const slugs = [
      ...Object.keys(collections).map(rule => slugOf("entry", rule)),
      ...Object.keys(ANSWERS).map(rule => slugOf("single", rule)),
    ];
    const published = KINDS.flatMap(kind =>
      PUBLISHES.map(rule => slugOf(kind, publishing(rule)))
    );
    await userWhoMay(t, PUBLISHER, "read", published);
    await grantTo(t, PUBLISHER, "publish", published);
    await userWhoMay(t, EDITOR, "read", slugs);
    await grantTo(t, EDITOR, "update", slugs);
  }, 180_000);
  afterAll(async () => {
    await t?.destroy();
  });

  interface Document {
    id: string;
    slug: string;
    read(who: Doc, how: Doc): Promise<Doc>;
    save(who: Doc, locale: string | undefined, data: Doc): Promise<unknown>;
  }

  interface Values {
    en?: Doc;
    de?: Doc;
    shared?: Doc;
  }

  /** The published document of `rule`, an entry of its own or the Single, with nothing waiting. */
  async function published(
    kind: "entry" | "single",
    rule: string,
    values: Values = {}
  ): Promise<Document> {
    const slug = slugOf(kind, rule);
    const api = t.nextly;
    const inLocale = (locale?: string) => (locale ? { locale } : {});
    let id = "";
    const document: Document = {
      get id() {
        return id;
      },
      slug,
      read: async (who, how) =>
        (kind === "single"
          ? await api.findSingle({ slug, ...how, ...who } as never)
          : await api.findByID({
              collection: slug,
              id,
              ...how,
              ...who,
            } as never)) as unknown as Doc,
      save: (who, locale, data) =>
        kind === "single"
          ? api.updateSingle({
              slug,
              ...inLocale(locale),
              data,
              ...who,
            } as never)
          : api.update({
              collection: slug,
              id,
              ...inLocale(locale),
              data,
              ...who,
            } as never),
    };
    const live = (locale: Language) => ({
      title: LIVE[locale],
      body: LIVE[locale],
      region: null,
      ...(locale === "en" ? { area: null, ...values.shared } : {}),
      ...values[locale],
      status: "published",
    });
    if (kind === "single") {
      await document.save(trusted, "en", { ...live("en"), _overwrite: true });
      id = String((await document.read(trusted, {})).id);
    } else {
      const made = (await api.create({
        collection: slug,
        locale: "en",
        data: live("en"),
        ...trusted,
      } as never)) as unknown as { item: { id: string } };
      id = made.item.id;
    }
    await document.save(trusted, "de", { ...live("de"), _overwrite: true });
    return document;
  }

  /** Holds a change in each language, as somebody else's saves. */
  async function hold(document: Document): Promise<void> {
    for (const locale of ["en", "de"] as const) {
      await document.save(trusted, locale, {
        title: WAITING[locale],
        _overwrite: true,
      });
    }
  }

  describe.each(KINDS)("%s", kind => {
    it("somebody who may save German alone reads back their own words, and a second save keeps them", async () => {
      const document = await published(kind, "German alone");
      const first = await document.read(editor, { locale: "de", draft: true });
      expect(first.title).toBe(LIVE.de);
      await document.save(editor, "de", {
        title: "my title",
        body: "my body",
        _rev: first._rev,
      });

      const again = await document.read(editor, { locale: "de", draft: true });
      expect(again).toMatchObject({ title: "my title", body: "my body" });
      // As a form saves: every value it was shown, one of them edited.
      await document.save(editor, "de", {
        title: again.title,
        body: `${String(again.body)}, longer`,
        _rev: again._rev,
      });

      for (const who of [editor, trusted]) {
        expect(
          await document.read(who, { locale: "de", draft: true })
        ).toMatchObject({ title: "my title", body: "my body, longer" });
      }
      // Nothing of it is live.
      expect(await document.read(editor, { locale: "de" })).toMatchObject({
        title: LIVE.de,
        body: LIVE.de,
      });
    });

    it("a read of every language shows the default language's change or none, and no other language's", async () => {
      for (const [rule, title] of [
        ["German alone", LIVE.en],
        ["whatever takes in English", WAITING.en],
        // Told every language the read involves, it would refuse.
        ["English alone", WAITING.en],
      ]) {
        const document = await published(kind, rule);
        await hold(document);
        const read = await document.read(editor, {
          locale: "all",
          draft: true,
        });
        expect(read.title, rule).toBe(title);
        expect(JSON.stringify(read), rule).not.toContain(WAITING.de);
      }
    });
  });

  const mine = { region: EDITOR };
  const rows: {
    kind: "entry" | "single";
    rule: string;
    filled: string;
    values?: Values;
    may: readonly Language[];
  }[] = [
    ...KINDS.flatMap(kind => [
      { kind, rule: "German alone", filled: "", may: ["de"] as const },
      {
        kind,
        rule: "whatever takes in English",
        filled: "",
        may: ["en"] as const,
      },
      { kind, rule: "everyone", filled: "", may: ["en", "de"] as const },
      { kind, rule: "no one", filled: "", may: [] as const },
    ]),
    {
      kind: "entry",
      rule: "a region of one's own",
      filled: ", filled in English alone",
      values: { en: mine },
      may: ["en"],
    },
    {
      kind: "entry",
      rule: "a region of one's own",
      filled: ", filled in German alone",
      values: { de: mine },
      may: ["de"],
    },
    {
      kind: "entry",
      rule: "a region of one's own",
      filled: ", filled in both",
      values: { en: mine, de: mine },
      may: ["en", "de"],
    },
    {
      kind: "entry",
      rule: "no region",
      filled: ", filled in English alone",
      values: { en: mine },
      may: ["de"],
    },
    {
      kind: "entry",
      rule: "no region",
      filled: ", filled in German alone",
      values: { de: mine },
      may: ["en"],
    },
    // Refused as a filter a write rule may not answer, so nobody is let through.
    {
      kind: "entry",
      rule: "a card of one's own",
      filled: "",
      values: { en: { card: { owner: EDITOR } } },
      may: [],
    },
    {
      kind: "entry",
      rule: "an area of one's own",
      filled: "",
      values: { shared: { area: EDITOR } },
      may: ["en", "de"],
    },
    {
      kind: "entry",
      rule: "an area of one's own",
      filled: ", held by nobody",
      may: [],
    },
  ];

  it.each(rows)(
    '$kind, saved by the rule "$rule"$filled: the change is shown where the save is let through',
    async ({ kind, rule, values, may }) => {
      const document = await published(kind, rule, values);
      await hold(document);
      for (const locale of [undefined, "en", "de"] as const) {
        const language = locale ?? "en";
        const saved = may.includes(language);
        // Each fallback a read may ask for: its default, none, and either language by name.
        for (const fallback of [
          {},
          { fallbackLocale: false },
          { fallbackLocale: "en" },
          { fallbackLocale: "de" },
        ]) {
          const how = { ...(locale ? { locale } : {}), ...fallback };
          const label = JSON.stringify(how);
          expect(
            (await document.read(editor, { ...how, draft: true })).title,
            label
          ).toBe((saved ? WAITING : LIVE)[language]);
          // Not asked for, no one is shown it; trusted code always is.
          expect((await document.read(editor, how)).title, label).toBe(
            LIVE[language]
          );
          expect(
            (await document.read(trusted, { ...how, draft: true })).title,
            label
          ).toBe(WAITING[language]);
        }
        const saving = document.save(editor, locale, {
          title: WAITING[language],
          _overwrite: true,
        });
        if (saved) await saving;
        else await expect(saving).rejects.toMatchObject({ code: "FORBIDDEN" });
      }
    }
  );

  describe.each(KINDS)("%s", kind => {
    const publisher = {
      overrideAccess: false,
      user: { id: PUBLISHER, roles: [] },
    };

    it.each([
      { rule: "German alone", may: ["de"] },
      { rule: "English alone", may: ["en"] },
      { rule: "everyone", may: ["en", "de"] },
    ] as const)(
      'somebody who may only publish, by the rule "$rule": shown where the publish is let through',
      async ({ rule, may }) => {
        const document = await published(kind, publishing(rule));
        await hold(document);
        for (const locale of ["en", "de"] as const) {
          const lets = (may as readonly Language[]).includes(locale);
          for (const fallback of [{}, { fallbackLocale: false }]) {
            const how = { locale, ...fallback, draft: true };
            expect(
              (await document.read(publisher, how)).title,
              JSON.stringify(how)
            ).toBe((lets ? WAITING : LIVE)[locale]);
          }
        }
        for (const locale of ["en", "de"] as const) {
          const publish = document.save(publisher, locale, {
            status: "published",
            _overwrite: true,
          });
          if ((may as readonly Language[]).includes(locale)) await publish;
          else
            await expect(publish).rejects.toMatchObject({ code: "FORBIDDEN" });
        }
      }
    );

    it("an API key over REST, shown where its save is let through", async () => {
      const document = await published(kind, "German alone");
      await hold(document);
      const { key } = await keyHolding(
        t,
        [`read-${document.slug}`, `update-${document.slug}`],
        { email: `${document.slug}@example.com`, name: `Key ${kind}` }
      );
      const path =
        kind === "single"
          ? ["singles", document.slug]
          : ["collections", document.slug, "entries", document.id];
      for (const locale of ["en", "de"] as const) {
        const lets = locale === "de";
        for (const fallback of ["", "&fallback-locale=none"]) {
          const read = await rest(
            key,
            "GET",
            path,
            undefined,
            `locale=${locale}&draft=true${fallback}`
          );
          expect(read.status).toBe(200);
          expect((read.json as Doc).title, `${locale}${fallback}`).toBe(
            (lets ? WAITING : LIVE)[locale]
          );
        }
        const saved = await rest(
          key,
          "PATCH",
          path,
          { title: WAITING[locale], _overwrite: true },
          `locale=${locale}`
        );
        expect(saved.status, locale).toBe(lets ? 200 : 403);
      }
    });

    it("a language the site no longer has shows no change kept under its name", async () => {
      const document = await published(kind, "everyone");
      await document.save(trusted, "de", {
        title: "kept under a removed language",
        _overwrite: true,
      });
      // As a site that has since removed French keeps it.
      const ref = {
        scopeKind: kind === "single" ? "single" : "collection",
        scopeSlug: document.slug,
        entryId: document.id,
      } as const;
      await t.adapter.update(
        VERSIONS_TABLE,
        { locale: "fr", draftKey: workingDraftKey(ref, "fr") },
        {
          and: [
            { column: "draftKey", op: "=", value: workingDraftKey(ref, "de") },
          ],
        }
      );
      const read = await document.read(editor, { locale: "fr", draft: true });
      expect(read.title).toBe(LIVE.en);
      expect(read).not.toHaveProperty("_isWorkingDraft");
    });
  });

  it("is shown whichever states the read names, but for the published alone", async () => {
    const document = await published("entry", "a region of one's own", {
      en: mine,
      de: mine,
    });
    await hold(document);
    for (const [status, title] of [
      ["all", WAITING.de],
      ["draft", WAITING.de],
      ["published", LIVE.de],
    ]) {
      const how = { locale: "de", draft: true, status };
      expect((await document.read(editor, how)).title, status).toBe(title);
    }
  });

  it("a read answers while the translations table is not there, where its save is judged without it too", async () => {
    const document = await published(
      "entry",
      "a region, its table taken away",
      {
        en: mine,
      }
    );
    await hold(document);
    const table = `dc_${document.slug}_locales`;
    await (
      t.adapter as unknown as { executeQuery(sql: string): Promise<unknown> }
    ).executeQuery(
      `DROP TABLE ${dialect === "mysql" ? `\`${table}\`` : `"${table}"`}`
    );
    forgetCompanionReadiness(t.adapter);
    const live = await document.read(editor, {});
    const asked = await document.read(editor, { draft: true });
    expect(asked.title).toBe(live.title);
    await expect(
      document.save(editor, "en", { title: "saved", _overwrite: true })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("a translation not published yet is judged by its own values, as its save is", async () => {
    for (const [values, shown] of [
      [{ en: mine }, "live"],
      [{ de: mine }, "waiting"],
    ] as const) {
      const document = await published("entry", "a region of one's own", {
        ...values,
        shared: { area: "live" },
      });
      await document.save(trusted, "de", { status: "draft", _overwrite: true });
      // A shared value, held while English is live, which every language's draft shows.
      await document.save(trusted, "en", { area: "waiting", _overwrite: true });
      expect(
        (
          await document.read(editor, {
            locale: "de",
            draft: true,
            status: "all",
          })
        ).area
      ).toBe(shown);
      const saving = document.save(editor, "de", {
        title: "saved",
        _overwrite: true,
      });
      if (shown === "waiting") await saving;
      else await expect(saving).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
  });
});
