/**
 * A preview link shows a draft to whoever holds it, so it is judged each time it is opened: in the
 * one language being drawn, as the person who made it, by the question a save of that language
 * asks. The same for a link that names a language, one that names none, and every document a page
 * embeds.
 *
 * The update rules here answer a filter on a text kept per language, or look at the language they
 * are told, so the same person may save one language of an entry and not the other.
 */
import { decodeJwt } from "jose";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

import {
  grantTo,
  userWhoMay,
} from "../../../__tests__/fixtures/permission-holders";
import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import { assertEntryPreviewable } from "../../../api/preview-access";
import { buildClaims } from "../../../auth/jwt/claims";
import { signAccessToken } from "../../../auth/jwt/sign";
import { signPreviewToken } from "../../../auth/preview/preview-token";
import { defineCollection, defineSingle, text } from "../../../config";
import { env } from "../../../lib/env";
import { LanguageRegistry } from "../../../domains/i18n/language-registry";
import { LanguageSettingsService } from "../../../domains/i18n/services/language-settings-service";
import { storedLanguageReader } from "../../../domains/i18n/stored-language-reader";
import { describeEachDialect } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { createDynamicHandlers } from "../../../routeHandler";
import { consoleLogger } from "../../../shared/types";
import type { AccessRuleContext } from "../../../shared/types/access";
import { createContentRoute } from "../../routing/content-route";
import {
  resolveContent,
  type ContentEntry,
} from "../../routing/resolve-content";
import { createSingleRoute } from "../../routing/single-route";
import { previewDraftGate } from "../preview-draft-gate";
import { PREVIEW_SCOPE_COOKIE } from "../preview-route";
import { previewSingleDraftGate } from "../preview-single-draft-gate";

// Written for per-language storage, as every installation runs it (`storage-layout`).
perLanguageStorageSuite();

const SECRET = "a-link-opens-for-its-maker-secret-32-chars!!";
const MAKER = "linkmaker";
/** Translated, and saved by anybody with the permission. */
const PAGES = "linkmaker_pages";
/** Translated, and saved in each language whose region is the maker's. */
const PARTS = "linkmaker_parts";
/** As PARTS, and not translated: its text is kept per language all the same. */
const NOTES = "linkmaker_notes";
/** Saved by whoever is told English, alone or among others. */
const WITH_ENGLISH = "linkmaker_with_english";
/** Saved by whoever is told English alone. */
const ENGLISH_ALONE = "linkmaker_english_alone";
/** Saved by whoever is told German alone. */
const GERMAN_ALONE = "linkmaker_german_alone";
/** A Single, saved as WITH_ENGLISH is. */
const BANNER = "linkmaker_banner";
/** A Single, translated and saved by anybody with the permission. */
const BANNER_OF_ALL = "linkmaker_banner_of_all";

type Language = "en" | "de" | "pt-BR";

const mine = ({ user }: AccessRuleContext) => ({
  region: { equals: user?.id ?? "" },
});
const withEnglish = ({ locales }: AccessRuleContext) =>
  locales?.includes("en") === true;
const englishAlone = ({ locales }: AccessRuleContext) =>
  locales?.every(locale => locale === "en") === true;

const germanAlone = ({ locales }: AccessRuleContext) =>
  locales?.every(locale => locale === "de") === true;

/** A signed link to `document`, to `locale` or to none. */
const link = async (
  document: { collection: string; entryId: string } | { single: string },
  locale?: string
) => {
  const scope =
    "single" in document ? { kind: "single" as const, ...document } : document;
  const { token } = await signPreviewToken(
    { ...scope, ...(locale ? { locale } : {}) },
    SECRET,
    {
      generation: 1,
      minter: MAKER,
      ttlSeconds: 600,
      ...("single" in document ? {} : { embeddedDrafts: true }),
    }
  );
  return token;
};

/** What a gate reads of a request that carries `token`. */
const carrying = (token: string) => ({
  secret: SECRET,
  generation: 1,
  cookies: async () => ({
    get: (name: string) =>
      name === PREVIEW_SCOPE_COOKIE
        ? { value: encodeURIComponent(token) }
        : undefined,
  }),
});

/** Kept with drafts, read by everybody and saved by whoever has the permission. */
const forAll = (localized: boolean) => ({
  status: true,
  ...(localized ? { localized: true } : {}),
  versions: { drafts: true },
  access: { read: () => true, update: () => true },
  fields: [text({ name: "title" })],
});

/**
 * An entry of PAGES at `slug` and the Single of all, each published in the
 * default language and in `locale`, with a draft waiting in `locale`.
 */
async function drafted(
  t: TestNextly,
  slug: string,
  locale: Language | undefined
): Promise<{ entryId: string }> {
  const trusted = { overrideAccess: true };
  const { item } = (await t.nextly.create({
    collection: PAGES,
    ...trusted,
    data: { slug, title: "live by default", status: "published" },
  } as never)) as unknown as { item: { id: string } };
  const language = locale ? { locale } : {};
  const named = locale ?? "plain";
  for (const data of [
    { title: `live ${named}`, slug, status: "published" },
    { title: `draft ${named}` },
  ]) {
    await t.nextly.update({
      collection: PAGES,
      id: item.id,
      ...trusted,
      ...language,
      data: { _overwrite: true, ...data },
    } as never);
  }
  for (const [each, data] of [
    [{}, { title: "live by default", status: "published" }],
    [language, { title: `live ${named}`, status: "published" }],
    [language, { title: `draft ${named}` }],
  ] as const) {
    await t.nextly.updateSingle({
      slug: BANNER_OF_ALL,
      ...trusted,
      ...each,
      data: { _overwrite: true, ...data },
    } as never);
  }
  return { entryId: item.id };
}

/** The titles a content route and a Single's route draw with these gates. */
async function drawnBy(
  t: TestNextly,
  route: {
    slug: string;
    routed: string | undefined;
    draft: unknown;
    single: unknown;
  }
) {
  const shared = {
    nextly: t.nextly,
    ...(route.routed === undefined ? {} : { locale: route.routed }),
    render: (drawn: { title?: unknown }) => drawn.title,
  };
  const page = createContentRoute({
    ...shared,
    collections: [PAGES],
    draft: route.draft,
  } as never);
  const single = createSingleRoute({
    ...shared,
    slug: BANNER_OF_ALL,
    draft: route.single,
  } as never);
  return {
    entry: await page.ContentPage({ params: { slug: [route.slug] } } as never),
    single: await single.SinglePage(),
  };
}

describeEachDialect("a preview link and who made it", dialect => {
  let t: TestNextly;
  const maker = { id: MAKER, roles: [] };

  beforeAll(async () => {
    const kept = (update: unknown, localized: boolean) => ({
      status: true,
      ...(localized ? { localized: true } : {}),
      versions: { drafts: true },
      access: { read: () => true, update },
      admin: { preview: { url: () => "/seen" } },
      fields: [text({ name: "title" }), text({ name: "region" })],
    });
    const collection = (slug: string, update: unknown, localized = true) =>
      defineCollection({ slug, ...kept(update, localized) } as never);
    t = await createTestNextly({
      dialect,
      seedPublic: true,
      localization: { locales: ["en", "de", "pt-BR"], defaultLocale: "en" },
      collections: [
        collection(PAGES, () => true),
        collection(PARTS, mine),
        collection(NOTES, mine, false),
        collection(WITH_ENGLISH, withEnglish),
        collection(ENGLISH_ALONE, englishAlone),
        collection(GERMAN_ALONE, germanAlone),
      ],
      singles: [
        defineSingle({ slug: BANNER, ...kept(withEnglish, false) } as never),
        defineSingle({
          slug: BANNER_OF_ALL,
          ...kept(() => true, true),
        } as never),
      ],
    });
    const slugs = [
      PAGES,
      PARTS,
      NOTES,
      WITH_ENGLISH,
      ENGLISH_ALONE,
      GERMAN_ALONE,
      BANNER,
      BANNER_OF_ALL,
    ];
    await userWhoMay(t, MAKER, "read", slugs);
    await grantTo(t, MAKER, "update", slugs);
    const settings = t.getService("generalSettingsService") as {
      updateSettings(data: { siteUrl: string }): Promise<unknown>;
    };
    await settings.updateSettings({ siteUrl: "https://site.example" });
    await t.nextly.updateSingle({
      slug: BANNER,
      overrideAccess: true,
      data: { _overwrite: true, title: "live", status: "published" },
    } as never);
  }, 180_000);
  afterAll(async () => {
    await t?.destroy();
  });

  const save = (
    collection: string,
    id: string,
    locale: Language,
    data: Record<string, unknown>
  ) =>
    t.nextly.update({
      collection,
      id,
      locale,
      overrideAccess: true,
      data: { _overwrite: true, ...data },
    } as never);

  /**
   * An entry published in English and German with a draft waiting in each, whose region is the
   * maker's in `may`.
   */
  async function entry(
    collection: string,
    may: readonly Language[] = ["en", "de"]
  ): Promise<string> {
    const region = (locale: Language) =>
      may.includes(locale) ? MAKER : "somebody";
    const made = (await t.nextly.create({
      collection,
      locale: "en",
      overrideAccess: true,
      data: { title: "live en", region: region("en"), status: "published" },
    } as never)) as unknown as { item: { id: string } };
    const { id } = made.item;
    await save(collection, id, "de", {
      title: "live de",
      region: region("de"),
      status: "published",
    });
    await save(collection, id, "en", { title: "draft en" });
    await save(collection, id, "de", { title: "draft de" });
    return id;
  }

  /** Whether a link to the entry, to `locale` or to none, may be made. */
  const mayMake = (collection: string, id: string, locale?: Language) =>
    assertEntryPreviewable(collection, id, maker, {
      routeAuthorized: false,
      ...(locale ? { locale } : {}),
    }).then(
      () => true,
      (error: { code?: string }) => {
        if (error.code === "FORBIDDEN") return false;
        throw error;
      }
    );

  /** What `token` grants a page of `collection` served in `locale`. */
  const open = (token: string, collection: string, locale?: string) =>
    previewDraftGate({ ...carrying(token), redirectTo: () => "/seen" })({
      collection,
      slug: "seen",
      ...(locale ? { locale } : {}),
    });

  /** Whether `token` opens the draft of `entryId` in each language, and on a page naming none. */
  async function opened(token: string, collection: string, entryId: string) {
    const at = async (locale?: Language) => {
      const grant = await open(token, collection, locale);
      if (grant === false) return false;
      expect(grant.entryId).toBe(entryId);
      // Read as the page reads it, so what opens is that language's draft.
      const shown = (await t.nextly.findByID({
        collection,
        id: entryId,
        overrideAccess: true,
        draft: true,
        ...(locale ? { locale } : {}),
      } as never)) as unknown as { title: string };
      expect(shown.title).toBe(`draft ${locale ?? "en"}`);
      return true;
    };
    return { en: await at("en"), de: await at("de"), unnamed: await at() };
  }

  /** A request of the maker's own to the preview link routes, or a stranger's. */
  async function ask(
    method: "GET" | "POST",
    path: string,
    body?: Record<string, unknown>,
    signedIn = true
  ) {
    const session = await signAccessToken(
      buildClaims({
        userId: MAKER,
        email: `${MAKER}@example.test`,
        name: MAKER,
        image: null,
        roleIds: [],
        sessionEpoch: 0,
      }),
      env.NEXTLY_SECRET as string
    );
    const handlers = createDynamicHandlers({
      config: { rateLimit: { enabled: false } },
    } as never);
    const response = await handlers[method](
      new Request(`http://localhost/api/${path}`, {
        method,
        headers: {
          origin: "http://localhost",
          ...(signedIn ? { cookie: `nextly_session=${session}` } : {}),
          "content-type": "application/json",
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      }),
      {
        params: Promise.resolve({ params: path.split("?")[0]!.split("/") }),
      } as never
    );
    const answer = (await response.json()) as {
      item?: { id: string; token: string };
      items?: { id?: string }[];
      error?: { message?: string };
    };
    return { status: response.status, ...answer };
  }

  it.each([PARTS, NOTES])(
    "a link naming no language shows each language of %s where its maker may save that one",
    async collection => {
      for (const may of [["en"], ["de"], ["en", "de"], []] as Language[][]) {
        const id = await entry(collection, may);
        const token = await link({ collection, entryId: id });
        const en = may.includes("en");
        expect(
          await opened(token, collection, id),
          `may save ${may.join(" and ") || "neither"}`
        ).toEqual({ en, de: may.includes("de"), unnamed: en });
      }
    }
  );

  it.each([PARTS, NOTES])(
    "a link to one language of %s is made, and opens, while its maker may save that one",
    async collection => {
      for (const may of [["en"], ["de"], ["en", "de"], []] as Language[][]) {
        const id = await entry(collection, may);
        for (const locale of ["en", "de"] as const) {
          const named = `a link to ${locale}, may save ${may.join(" and ")}`;
          expect(await mayMake(collection, id, locale), named).toBe(
            may.includes(locale)
          );
          expect(
            await opened(
              await link({ collection, entryId: id }, locale),
              collection,
              id
            ),
            named
          ).toEqual({
            en: false,
            de: false,
            unnamed: false,
            [locale]: may.includes(locale),
          });
        }
      }
    }
  );

  it.each([WITH_ENGLISH, ENGLISH_ALONE])(
    "a rule that looks at the language is told the one being drawn: %s",
    async collection => {
      const id = await entry(collection);
      expect(
        await opened(await link({ collection, entryId: id }), collection, id)
      ).toEqual({ en: true, de: false, unnamed: true });
    }
  );

  it("a link to a Single is judged in the language being drawn too", async () => {
    const token = await link({ single: BANNER });
    const at = async (locale?: string) =>
      (await previewSingleDraftGate(carrying(token))({
        slug: BANNER,
        ...(locale ? { locale } : {}),
      })) !== false;
    expect({
      en: await at("en"),
      de: await at("de"),
      unnamed: await at(),
    }).toEqual({ en: true, de: false, unnamed: true });
  });

  it.each([PAGES, NOTES])(
    "a page of %s shows the draft of what it embeds where its maker may save that in the language drawn",
    async collection => {
      const page = await entry(collection);
      const parts = {
        english: await entry(PARTS, ["en"]),
        german: await entry(PARTS, ["de"]),
        both: await entry(PARTS, ["en", "de"]),
      };
      const token = await link({ collection, entryId: page });
      for (const [drawn, shown] of [
        ["en", { english: true, german: false, both: true }],
        ["de", { english: false, german: true, both: true }],
        [undefined, { english: true, german: false, both: true }],
      ] as const) {
        const links = drawn
          ? [token, await link({ collection, entryId: page }, drawn)]
          : [token];
        for (const [i, each] of links.entries()) {
          const grant = await open(each, collection, drawn);
          if (grant === false) throw new Error("the page's link opens it");
          const allowed: Record<string, boolean | undefined> = {};
          for (const [name, part] of Object.entries(parts)) {
            allowed[name] = await grant.embeddedDrafts?.allows(PARTS, part);
          }
          expect(
            allowed,
            `drawn in ${drawn ?? "no named language"}, by a link naming ${i ? drawn : "none"}`
          ).toEqual(shown);
        }
      }
    }
  );

  it("a page without German text shows the published English in German, while an English draft waits", async () => {
    const slug = "falls-back";
    const made = (await t.nextly.create({
      collection: GERMAN_ALONE,
      locale: "en",
      overrideAccess: true,
      data: { title: "live en", slug, status: "published" },
    } as never)) as unknown as { item: { id: string } };
    const { id } = made.item;
    await save(GERMAN_ALONE, id, "en", { title: "draft en" });

    const grant = await open(
      await link({ collection: GERMAN_ALONE, entryId: id }),
      GERMAN_ALONE,
      "de"
    );
    if (grant === false) throw new Error("the link opens the German page");
    const drawn = (locale: Language) =>
      resolveContent(GERMAN_ALONE, slug, {
        nextly: t.nextly as never,
        locale,
        draft: true,
        entryId: grant.entryId,
        overrideAccess: true,
        trustedCollections: [GERMAN_ALONE],
        callerOverrideAccess: false,
        draftFieldAccessAs: grant.readAs,
      });
    expect((await drawn("de"))?.title).toBe("live en");
    // The draft is there: the same read in English finds it.
    expect((await drawn("en"))?.title).toBe("draft en");

    // The same entry embedded in another page, read as a page reads what it embeds.
    const page = await open(
      await link({ collection: PAGES, entryId: await entry(PAGES) }),
      PAGES,
      "de"
    );
    if (page === false) throw new Error("the page's link opens it");
    expect(await page.embeddedDrafts?.allows(GERMAN_ALONE, id)).toBe(true);
    const embedded = (await t.nextly.findByID({
      collection: GERMAN_ALONE,
      id,
      locale: "de",
      draft: true,
      overrideAccess: true,
      fieldAccessUser: page.readAs,
      enforceFieldAccess: true,
    } as never)) as unknown as { title: string };
    expect(embedded.title).toBe("live en");
  });

  it("a link stops opening a language once its maker may no longer save it, and the other goes on", async () => {
    const id = await entry(PARTS);
    const document = { collection: PARTS, entryId: id };
    const german = await link(document, "de");
    const either = await link(document);
    expect(await opened(german, PARTS, id)).toMatchObject({ de: true });
    expect(await opened(either, PARTS, id)).toMatchObject({
      en: true,
      de: true,
    });

    await save(PARTS, id, "de", { region: "somebody", status: "published" });

    expect(await opened(german, PARTS, id)).toMatchObject({ de: false });
    expect(await opened(either, PARTS, id)).toMatchObject({
      en: true,
      de: false,
    });
  });

  it("somebody who may save one language makes, lists and revokes the entry's links", async () => {
    // A rule that answers a filter, asked without a language as the list and the revocations ask.
    expect(await mayMake(PARTS, await entry(PARTS, ["en"]))).toBe(true);

    const id = await entry(WITH_ENGLISH);
    const document = { collection: WITH_ENGLISH, entryId: id };
    const made = await ask("POST", "preview-links", {
      ...document,
      locale: "en",
    });
    expect(made.status).toBe(200);
    const listed = () =>
      ask("GET", `preview-links?collection=${WITH_ENGLISH}&entryId=${id}`);
    const before = await listed();
    expect(before.status).toBe(200);
    expect(before.items?.map(item => item.id)).toContain(made.item?.id);
    const revoked = await ask("POST", "preview-links/revoke", document);
    expect(revoked.status).toBe(200);
    expect((await listed()).items?.map(item => item.id)).not.toContain(
      made.item?.id
    );
  });

  it("a language the site does not have opens nothing, and no link to it is made", async () => {
    const id = await entry(PAGES);
    const document = { collection: PAGES, entryId: id };
    const removed = await link(document, "fr");
    const either = await link(document);
    expect(await open(removed, PAGES, "fr")).toBe(false);
    expect(await opened(removed, PAGES, id)).toEqual({
      en: false,
      de: false,
      unnamed: false,
    });
    expect(await open(either, PAGES, "fr")).toBe(false);

    const refused = await ask("POST", "preview-links", {
      ...document,
      locale: "fr",
    });
    expect(refused.status).toBe(400);
    expect(refused.error?.message).toBe(
      '"fr" is not one of this site\'s languages.'
    );
    // Somebody not signed in is told the same of every language.
    for (const locale of ["fr", "de"]) {
      const stranger = await ask(
        "POST",
        "preview-links",
        { ...document, locale },
        false
      );
      expect(stranger.status, locale).toBe(401);
    }
  });

  it("a route that reads in a language the site does not have says so once", async () => {
    const id = await entry(PAGES);
    const token = await link({ collection: PAGES, entryId: id });
    const warn = vi.spyOn(consoleLogger, "warn").mockImplementation(() => {});
    try {
      expect(await open(token, PAGES, "xx")).toBe(false);
      expect(await open(token, PAGES, "xx")).toBe(false);
      const said = warn.mock.calls.filter(([message]) =>
        String(message).includes('"xx"')
      );
      expect(said).toHaveLength(1);
    } finally {
      warn.mockRestore();
    }
  });

  it("an older spelling of a language is that language, where a link is made and where it opens", async () => {
    const id = await entry(PAGES);
    await save(PAGES, id, "pt-BR", { title: "live pt", status: "published" });
    const document = { collection: PAGES, entryId: id };
    for (const [to, at] of [
      ["pt_BR", "pt-BR"],
      ["pt-BR", "pt_BR"],
      ["pt_BR", "pt_BR"],
    ] as const) {
      expect(
        await open(await link(document, to), PAGES, at),
        `a link to ${to} opened at ${at}`
      ).toMatchObject({ entryId: id });
    }

    const made = await ask("POST", "preview-links", {
      ...document,
      locale: "pt_BR",
    });
    expect(made.status).toBe(200);
    expect(decodeJwt(made.item?.token ?? "").loc).toBe("pt-BR");
  });

  it.each([
    { routed: undefined, drawn: "en" },
    { routed: "de", drawn: "de" },
    { routed: "pt_BR", drawn: "pt-BR" },
  ] as const)(
    "a route set to $routed draws the draft in $drawn, of an entry and of a Single",
    async ({ routed, drawn }) => {
      const slug = `drawn-in-${drawn.toLowerCase()}`;
      const { entryId } = await drafted(t, slug, drawn);
      expect(
        await drawnBy(t, {
          slug,
          routed,
          draft: previewDraftGate({
            ...carrying(await link({ collection: PAGES, entryId })),
            redirectTo: () => "/seen",
          }),
          single: previewSingleDraftGate(
            carrying(await link({ single: BANNER_OF_ALL }))
          ),
        })
      ).toEqual({ entry: `draft ${drawn}`, single: `draft ${drawn}` });
    }
  );

  it("a grant decided in another language than the route's shows the published page", async () => {
    const slug = "another-language";
    const { entryId } = await drafted(t, slug, "de");
    const readAs = maker;
    for (const locale of ["en", "pt_BR", "xx"]) {
      expect(
        await drawnBy(t, {
          slug,
          routed: "de",
          draft: () => ({ entryId, readAs, locale }),
          single: () => ({ readAs, locale }),
        }),
        `granted in ${locale}`
      ).toEqual({ entry: "live de", single: "live de" });
    }
    // One that grants nothing has no say in the language either.
    expect(
      await drawnBy(t, {
        slug,
        routed: "de",
        draft: () => ({ entryId: "", readAs, locale: "en" }),
        single: () => false,
      })
    ).toEqual({ entry: "live de", single: "live de" });
  });
});

describeEachDialect("a preview link on a site without languages", dialect => {
  let t: TestNextly | undefined;
  afterAll(async () => {
    await t?.destroy();
  });

  it.each([undefined, "en"])(
    "shows the draft on a route set to %s, of an entry and of a Single",
    async routed => {
      t ??= await createTestNextly({
        dialect,
        seedPublic: true,
        collections: [
          defineCollection({ slug: PAGES, ...forAll(false) } as never),
        ],
        singles: [
          defineSingle({ slug: BANNER_OF_ALL, ...forAll(false) } as never),
        ],
      });
      if (routed === undefined) {
        await userWhoMay(t, MAKER, "read", [PAGES, BANNER_OF_ALL]);
        await grantTo(t, MAKER, "update", [PAGES, BANNER_OF_ALL]);
      }
      const slug = `plain-${routed ?? "none"}`;
      const { entryId } = await drafted(t, slug, undefined);
      expect(
        await drawnBy(t, {
          slug,
          routed,
          draft: previewDraftGate({
            ...carrying(await link({ collection: PAGES, entryId })),
            redirectTo: () => "/seen",
          }),
          single: previewSingleDraftGate(
            carrying(await link({ single: BANNER_OF_ALL }))
          ),
        })
      ).toEqual({ entry: "draft plain", single: "draft plain" });
    }
  );
});

describeEachDialect(
  "a preview link where Settings keeps the languages",
  dialect => {
    let t: TestNextly | undefined;
    afterAll(async () => {
      await t?.destroy();
    });

    it("is judged and drawn in the default language as another server has just changed it", async () => {
      t = await createTestNextly({
        dialect,
        // Visitors read the published page.
        seedPublic: true,
        collections: [
          defineCollection({
            slug: WITH_ENGLISH,
            status: true,
            localized: true,
            versions: { drafts: true },
            access: { read: () => true, update: withEnglish },
            fields: [text({ name: "title" })],
          } as never),
          defineCollection({ slug: PAGES, ...forAll(true) } as never),
        ],
        singles: [
          defineSingle({ slug: BANNER_OF_ALL, ...forAll(true) } as never),
        ],
      });
      const { nextly, adapter } = t;
      const slugs = [WITH_ENGLISH, PAGES, BANNER_OF_ALL];
      await userWhoMay(t, MAKER, "read", slugs);
      await grantTo(t, MAKER, "update", slugs);
      const here = t.getService("languageRegistry") as LanguageRegistry;
      await new LanguageSettingsService(adapter, here).change({
        kind: "add",
        code: "de",
        label: "German",
      });
      const slug = "home";
      const { item } = (await nextly.create({
        collection: WITH_ENGLISH,
        locale: "en",
        overrideAccess: true,
        data: { title: "live en", slug, status: "published" },
      } as never)) as unknown as { item: { id: string } };
      for (const [locale, data] of [
        ["de", { title: "live de", slug, status: "published" }],
        ["de", { title: "draft de" }],
      ] as const) {
        await nextly.update({
          collection: WITH_ENGLISH,
          id: item.id,
          locale,
          overrideAccess: true,
          data: { _overwrite: true, ...data },
        } as never);
      }
      const { token } = await signPreviewToken(
        { collection: WITH_ENGLISH, entryId: item.id },
        SECRET,
        { generation: 1, minter: MAKER, ttlSeconds: 600 }
      );
      const page = createContentRoute({
        collections: [WITH_ENGLISH],
        nextly,
        render: (drawn: ContentEntry) => drawn.title,
        draft: previewDraftGate({
          secret: SECRET,
          generation: 1,
          cookies: async () => ({
            get: (name: string) =>
              name === PREVIEW_SCOPE_COOKIE
                ? { value: encodeURIComponent(token) }
                : undefined,
          }),
          redirectTo: () => "/home",
        }),
      });
      const drawn = () =>
        page.ContentPage({ params: { slug: [slug] } } as never);
      expect(await drawn()).toBe("live en");

      // Another server, with a list of its own on the same database.
      const there = new LanguageRegistry({
        reader: storedLanguageReader(adapter),
      });
      await there.refresh();
      await new LanguageSettingsService(adapter, there).change({
        kind: "setDefault",
        code: "de",
      });
      // As long as a server may go on with the list it read.
      await new Promise(done => setTimeout(done, 1_100));

      // German is drawn now, whose waiting draft the link's maker may not save.
      expect(await drawn()).toBe("live de");

      // And whoever may save it is shown the draft, on routes that name no language.
      const { entryId } = await drafted(t, "of-all", "de");
      expect(
        await drawnBy(t, {
          slug: "of-all",
          routed: undefined,
          draft: previewDraftGate({
            ...carrying(await link({ collection: PAGES, entryId })),
            redirectTo: () => "/of-all",
          }),
          single: previewSingleDraftGate(
            carrying(await link({ single: BANNER_OF_ALL }))
          ),
        })
      ).toEqual({ entry: "draft de", single: "draft de" });
    });
  }
);
