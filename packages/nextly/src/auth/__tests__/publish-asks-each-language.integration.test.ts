/**
 * Publishing several languages at once asks the publish rule once for each
 * language going live, on a real database.
 *
 * The rule here refuses French alone. Asked once for the whole publish, told
 * every language and no single one, a rule written `locale !== "fr"` lets
 * French go live; asked once per language, it refuses the publish, and since
 * the publish is one transaction, nothing goes live. A publish with no French
 * going live is allowed. Asked as a signed-in user who is not a super-admin,
 * so the rule decides.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  defineCollection,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  text,
} from "../../config";
import { CollectionMutationService } from "../../domains/collections/services/collection-mutation-service";
import type { SingleEntryService } from "../../domains/singles/services/single-entry-service";
import { SingleMutationService } from "../../domains/singles/services/single-mutation-service";
import { SinglePublishAllService } from "../../domains/singles/services/single-publish-all";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../plugins/test-nextly";
import type { CollectionsHandler } from "../../services/collections-handler";
import type { AccessRuleContext } from "../../shared/types/access";
import {
  grantTo,
  userWhoMay,
} from "../../__tests__/fixtures/permission-holders";

let current: TestNextly | undefined;
afterEach(async () => {
  // A case spies on a service's prototype, which outlives its boot.
  vi.restoreAllMocks();
  await current?.destroy();
  current = undefined;
});

const ARTICLES = "articles";
const NO_ENGLISH_ARTICLES = "noenglisharticles";
const GROUPED_ARTICLES = "groupedarticles";
const HELD_PAGES = "heldpages";
const BANNER = "banner";
const NO_ENGLISH = "noenglishbanner";
const UNPUBLISHABLE = "unpublishablebanner";
const GROWING_ARTICLES = "growingarticles";
const GROWING_BANNER = "growingbanner";
const SHARED_ARTICLES = "sharedarticles";
const SHARED_BANNER = "sharedbanner";
const PENDING_PAGES = "pendingpages";
const NESTED_ARTICLES = "nestedarticles";
const NESTED_BANNER = "nestedbanner";
const SHARED_PENDING_PAGES = "sharedpendingpages";
const SHARED_PENDING_BANNER = "sharedpendingbanner";
const SHARED_NESTED = "sharednested";
const SHARED_NESTED_BANNER = "sharednestedbanner";
const PENDING_BANNER = "pendingbanner";
const FRENCH_INVOLVED_ARTICLES = "frenchinvolvedarticles";
const UNPUBLISHABLE_ARTICLES = "unpublishablearticles";
const FRENCH_INVOLVED_BANNER = "frenchinvolvedbanner";
const USER = { id: "user-1", isActive: true };
/** May read and update everything here, and publish nothing. */
const EDITOR = { id: "editor-1", isActive: true };

/** Every question the publish rule was asked, in order. */
let asked: { locale?: string; locales: string[] }[] = [];

/** Refuses English, the default language. */
const englishRefused = ({ locale }: AccessRuleContext) => locale !== "en";

/** Refuses anything involving French, by the languages it is told. */
const frenchInvolvedRefused = ({ locales }: AccessRuleContext) =>
  !locales.includes("fr");

/** Each rule ask and each transaction opened, in the order they happened. */
let order: string[] = [];

/** Refuses French, and records what it was asked. */
const frenchRefused = ({ locale, locales }: AccessRuleContext) => {
  asked.push({ locale, locales: [...locales] });
  order.push("ask");
  return locale !== "fr";
};

/**
 * Run once, when the publish rule is first asked, then cleared: a case uses it
 * to change what goes live between the rule's answer and the publish's write,
 * as a concurrent writer could.
 */
let onFirstAsk: (() => Promise<void>) | undefined;

/** Allows, after running `onFirstAsk`. */
const changesWhatGoesLive = async () => {
  const run = onFirstAsk;
  onFirstAsk = undefined;
  await run?.();
  return true;
};

/** Records each transaction the publish opens, beside the rule's asks. */
function recordTransactions(t: TestNextly): void {
  const open = t.adapter.transaction.bind(t.adapter);
  vi.spyOn(t.adapter, "transaction").mockImplementation(((
    ...args: Parameters<typeof open>
  ) => {
    order.push("transaction");
    return open(...args);
  }) as typeof open);
}

async function boot(dialect: TestDialect): Promise<TestNextly> {
  asked = [];
  order = [];
  onFirstAsk = undefined;
  const config: Parameters<typeof createTestNextly>[0] = {
    dialect,
    localization: { locales: ["en", "fr", "de"], defaultLocale: "en" },
    fieldGroups: [
      defineFieldGroup({
        slug: "articlemeta",
        localized: true,
        fields: [text({ name: "note" })],
      }),
      // Not localized itself, but it holds a group that is.
      defineFieldGroup({
        slug: "articlewrap",
        fields: [fieldGroup({ name: "meta", component: "articlemeta" })],
      }),
    ],
    collections: [
      defineCollection({
        slug: SHARED_ARTICLES,
        // Not localized: one set of values, shown in every language.
        status: true,
        access: {
          create: () => true,
          read: () => true,
          update: () => true,
          publish: frenchInvolvedRefused,
        },
        fields: [text({ name: "heading" })],
      }),
      defineCollection({
        slug: GROWING_ARTICLES,
        localized: true,
        status: true,
        access: {
          create: () => true,
          read: () => true,
          update: () => true,
          publish: changesWhatGoesLive,
        },
        fields: [text({ name: "heading" })],
      }),
      defineCollection({
        slug: UNPUBLISHABLE_ARTICLES,
        localized: true,
        status: true,
        access: {
          create: () => true,
          read: () => true,
          update: () => true,
          publish: () => false,
        },
        fields: [text({ name: "heading" })],
      }),
      defineCollection({
        slug: FRENCH_INVOLVED_ARTICLES,
        localized: true,
        status: true,
        access: {
          create: () => true,
          read: () => true,
          update: () => true,
          publish: frenchInvolvedRefused,
        },
        fields: [text({ name: "heading" })],
      }),
      defineCollection({
        slug: NO_ENGLISH_ARTICLES,
        localized: true,
        status: true,
        access: {
          create: () => true,
          read: () => true,
          update: () => true,
          publish: englishRefused,
        },
        fields: [text({ name: "heading" })],
      }),
      defineCollection({
        slug: SHARED_PENDING_PAGES,
        localized: true,
        status: true,
        versions: { drafts: true },
        access: {
          create: () => true,
          read: () => true,
          update: () => true,
          publish: frenchRefused,
        },
        fields: [
          text({ name: "title" }),
          // Shared: one value, shown in every language.
          text({ name: "code", localized: false }),
        ],
      }),
      defineCollection({
        slug: SHARED_NESTED,
        // Not localized, but it holds a group that holds a localized one.
        status: true,
        access: {
          create: () => true,
          read: () => true,
          update: () => true,
          publish: frenchRefused,
        },
        fields: [
          text({ name: "heading" }),
          fieldGroup({ name: "wrap", component: "articlewrap" }),
        ],
      }),
      defineCollection({
        slug: NESTED_ARTICLES,
        localized: true,
        status: true,
        access: {
          create: () => true,
          read: () => true,
          update: () => true,
          publish: frenchRefused,
        },
        fields: [
          text({ name: "heading" }),
          fieldGroup({ name: "wrap", component: "articlewrap" }),
        ],
      }),
      defineCollection({
        slug: GROUPED_ARTICLES,
        localized: true,
        status: true,
        access: {
          create: () => true,
          read: () => true,
          update: () => true,
          publish: frenchRefused,
        },
        fields: [
          text({ name: "heading" }),
          // Its values are stored per language, in the group's own table.
          fieldGroup({ name: "meta", component: "articlemeta" }),
        ],
      }),
      defineCollection({
        slug: HELD_PAGES,
        localized: true,
        status: true,
        // Keeps drafts, so a status-less save on a published entry is held.
        versions: { drafts: true },
        access: {
          create: () => true,
          read: () => true,
          update: () => true,
          publish: () => false,
        },
        fields: [text({ name: "title" })],
      }),
      defineCollection({
        slug: PENDING_PAGES,
        localized: true,
        status: true,
        // Keeps drafts, so a status-less save on a published entry is held.
        versions: { drafts: true },
        access: {
          create: () => true,
          read: () => true,
          update: () => true,
          publish: englishRefused,
        },
        fields: [text({ name: "title" })],
      }),
      defineCollection({
        slug: ARTICLES,
        localized: true,
        status: true,
        access: {
          create: () => true,
          read: () => true,
          update: () => true,
          publish: frenchRefused,
        },
        fields: [text({ name: "heading" })],
      }),
    ],
    singles: [
      defineSingle({
        slug: BANNER,
        localized: true,
        status: true,
        access: {
          read: () => true,
          update: () => true,
          publish: frenchRefused,
        },
        fields: [text({ name: "headline" })],
      }),
      defineSingle({
        slug: SHARED_BANNER,
        // Not localized: one set of values, shown in every language.
        status: true,
        access: {
          read: () => true,
          update: () => true,
          publish: frenchInvolvedRefused,
        },
        fields: [text({ name: "headline" })],
      }),
      defineSingle({
        slug: FRENCH_INVOLVED_BANNER,
        localized: true,
        status: true,
        access: {
          read: () => true,
          update: () => true,
          publish: frenchInvolvedRefused,
        },
        fields: [text({ name: "headline" })],
      }),
      defineSingle({
        slug: GROWING_BANNER,
        localized: true,
        status: true,
        access: {
          read: () => true,
          update: () => true,
          publish: changesWhatGoesLive,
        },
        fields: [text({ name: "headline" })],
      }),
      defineSingle({
        slug: NO_ENGLISH,
        localized: true,
        status: true,
        access: {
          read: () => true,
          update: () => true,
          publish: englishRefused,
        },
        fields: [text({ name: "headline" })],
      }),
      defineSingle({
        slug: SHARED_PENDING_BANNER,
        localized: true,
        status: true,
        versions: { drafts: true },
        access: {
          read: () => true,
          update: () => true,
          publish: frenchRefused,
        },
        fields: [
          text({ name: "headline" }),
          text({ name: "code", localized: false }),
        ],
      }),
      defineSingle({
        slug: SHARED_NESTED_BANNER,
        status: true,
        access: {
          read: () => true,
          update: () => true,
          publish: frenchRefused,
        },
        fields: [
          text({ name: "headline" }),
          fieldGroup({ name: "wrap", component: "articlewrap" }),
        ],
      }),
      defineSingle({
        slug: NESTED_BANNER,
        localized: true,
        status: true,
        access: {
          read: () => true,
          update: () => true,
          publish: frenchRefused,
        },
        fields: [
          text({ name: "headline" }),
          fieldGroup({ name: "wrap", component: "articlewrap" }),
        ],
      }),
      defineSingle({
        slug: PENDING_BANNER,
        localized: true,
        status: true,
        // Keeps drafts, so a status-less save on a published Single is held.
        versions: { drafts: true },
        access: {
          read: () => true,
          update: () => true,
          publish: englishRefused,
        },
        fields: [text({ name: "headline" })],
      }),
      defineSingle({
        slug: UNPUBLISHABLE,
        localized: true,
        status: true,
        // Keeps drafts, so a status-less save on a published Single is held.
        versions: { drafts: true },
        access: {
          read: () => true,
          update: () => true,
          publish: () => false,
        },
        fields: [text({ name: "headline" })],
      }),
    ],
  };
  current = await createTestNextly(config);
  // A code rule only narrows the permission, so the user holds every action
  // this file asks on each collection and Single it defines, read from the
  // config itself, and the rules alone decide.
  const targets = [
    ...(config.collections ?? []),
    ...(config.singles ?? []),
  ].map(entity => entity.slug);
  await userWhoMay(current, USER.id, "read", targets);
  for (const action of ["create", "update", "publish", "unpublish"]) {
    await grantTo(current, USER.id, action, targets);
  }
  await userWhoMay(current, EDITOR.id, "read", targets);
  await grantTo(current, EDITOR.id, "update", targets);
  return current;
}

const handlerOf = (t: TestNextly): CollectionsHandler =>
  t.getService("collectionsHandler");
const singlesOf = (t: TestNextly): SingleEntryService =>
  t.getService("singleEntryService");

/** An article with a draft in each of `locales`, written by trusted code. */
async function draftArticle(
  t: TestNextly,
  locales: readonly string[]
): Promise<string> {
  const created = await t.nextly.create({
    collection: ARTICLES,
    // A title too: publishing is refused by the title's required rule since
    // an untitled draft stays untitled (#6010).
    data: { title: "en", heading: "en", status: "draft" },
  });
  const { id } = created.item;
  if (typeof id !== "string") throw new TypeError("a created entry has an id");
  for (const locale of locales.filter(code => code !== "en")) {
    await t.nextly.update({
      collection: ARTICLES,
      id,
      locale,
      data: { heading: locale, _overwrite: true },
    });
  }
  return id;
}

async function mainStatus(t: TestNextly, id: string): Promise<unknown> {
  const entry = await handlerOf(t).getEntry({
    collectionName: ARTICLES,
    entryId: id,
    overrideAccess: true,
  });
  return (entry.data as { status?: unknown } | null)?.status;
}

const publishedLocales = () =>
  asked.filter(question => question.locale !== undefined);

describe.each(getConfiguredTestDialects())(
  "publishing several languages at once asks each language (%s)",
  dialect => {
    it("refuses publishing every language of an entry with a French draft, and publishes nothing", async () => {
      const t = await boot(dialect);
      const id = await draftArticle(t, ["en", "fr", "de"]);
      asked = [];

      const refused = await handlerOf(t).publishAllLocales({
        collectionName: ARTICLES,
        entryId: id,
        overrideAccess: false,
        user: USER,
        data: { _overwrite: true },
      });

      expect(refused.success).toBe(false);
      expect(refused.statusCode).toBe(403);
      expect(await mainStatus(t, id)).toBe("draft");
      // Asked once for each language going live, each told all of them.
      expect(
        publishedLocales()
          .map(question => question.locale)
          .sort()
      ).toEqual(["de", "en", "fr"]);
      for (const question of publishedLocales()) {
        expect([...question.locales].sort()).toEqual(["de", "en", "fr"]);
      }
    });

    it("publishes every language of an entry with no French draft", async () => {
      const t = await boot(dialect);
      const id = await draftArticle(t, ["en", "de"]);

      const allowed = await handlerOf(t).publishAllLocales({
        collectionName: ARTICLES,
        entryId: id,
        overrideAccess: false,
        user: USER,
        data: { _overwrite: true },
      });

      expect(allowed.success).toBe(true);
      expect(await mainStatus(t, id)).toBe("published");
    });

    it("refuses publishing every language through the Direct API's every-language write", async () => {
      const t = await boot(dialect);
      const id = await draftArticle(t, ["en", "fr", "de"]);

      await expect(
        t.nextly.update({
          collection: ARTICLES,
          id,
          locale: "*",
          data: { status: "published", _overwrite: true },
          overrideAccess: false,
          user: USER,
        })
      ).rejects.toMatchObject({ statusCode: 403 });
      expect(await mainStatus(t, id)).toBe("draft");
    });

    it("refuses publishing every language of a Single with a French draft, and allows it without one", async () => {
      const t = await boot(dialect);
      // Drafts in English and German first: publishing those is allowed.
      for (const locale of ["en", "de"]) {
        await singlesOf(t).update(
          BANNER,
          { headline: locale, _overwrite: true },
          { overrideAccess: true, locale }
        );
      }
      const allowed = await singlesOf(t).publishAllLocales(BANNER, {
        overrideAccess: false,
        user: USER,
        data: { _overwrite: true },
      });
      expect(allowed.success).toBe(true);

      // Then a French draft: publishing every language now refuses.
      await singlesOf(t).update(
        BANNER,
        { headline: "fr", _overwrite: true },
        { overrideAccess: true, locale: "fr" }
      );
      const refused = await singlesOf(t).publishAllLocales(BANNER, {
        overrideAccess: false,
        user: USER,
        data: { _overwrite: true },
      });
      expect(refused.success).toBe(false);
      expect(refused.statusCode).toBe(403);
    });

    it("refuses publishing every language of a Single through its every-language write when French would go live", async () => {
      const t = await boot(dialect);
      const publishEvery = () =>
        singlesOf(t).update(
          BANNER,
          { status: "published", _overwrite: true },
          { overrideAccess: false, user: USER, locale: "*" }
        );
      for (const locale of ["en", "de"]) {
        await singlesOf(t).update(
          BANNER,
          { headline: locale, _overwrite: true },
          { overrideAccess: true, locale }
        );
      }
      expect((await publishEvery()).success).toBe(true);

      await singlesOf(t).update(
        BANNER,
        { headline: "fr", _overwrite: true },
        { overrideAccess: true, locale: "fr" }
      );
      const refused = await publishEvery();
      expect(refused.success).toBe(false);
      expect(refused.statusCode).toBe(403);
    });

    it("judges a write to every language that publishes an entry by the languages going live, as publishing every language does", async () => {
      const t = await boot(dialect);
      // English and German drafts, and no French: French does not go live, so
      // a rule refusing anything that involves French allows the publish.
      const created = await t.nextly.create({
        collection: FRENCH_INVOLVED_ARTICLES,
        // A title too: publishing is refused by the title's required rule
        // since an untitled draft stays untitled (#6010).
        data: { title: "en", heading: "en", status: "draft" },
      });
      const { id } = created.item;
      if (typeof id !== "string")
        throw new TypeError("a created entry has an id");
      await t.nextly.update({
        collection: FRENCH_INVOLVED_ARTICLES,
        id,
        locale: "de",
        data: { heading: "de", _overwrite: true },
      });
      const publishEntry = () =>
        t.nextly.update({
          collection: FRENCH_INVOLVED_ARTICLES,
          id,
          locale: "*",
          data: { status: "published", _overwrite: true },
          overrideAccess: false,
          user: USER,
        });

      await publishEntry();
      const entry = await handlerOf(t).getEntry({
        collectionName: FRENCH_INVOLVED_ARTICLES,
        entryId: id,
        overrideAccess: true,
      });
      expect((entry.data as { status?: unknown } | null)?.status).toBe(
        "published"
      );

      // The control: with a French draft, French goes live and it refuses.
      await t.nextly.update({
        collection: FRENCH_INVOLVED_ARTICLES,
        id,
        locale: "fr",
        data: { heading: "fr", _overwrite: true },
      });
      await expect(publishEntry()).rejects.toMatchObject({ statusCode: 403 });
    });

    it("judges a write to every language that publishes a Single by the languages going live, as publishing every language does", async () => {
      const t = await boot(dialect);
      // English and German drafts, and no French, as for the entry above.
      for (const locale of ["en", "de"]) {
        await singlesOf(t).update(
          FRENCH_INVOLVED_BANNER,
          { headline: locale, _overwrite: true },
          { overrideAccess: true, locale }
        );
      }
      const publishSingle = () =>
        singlesOf(t).update(
          FRENCH_INVOLVED_BANNER,
          { status: "published", _overwrite: true },
          { overrideAccess: false, user: USER, locale: "*" }
        );

      const allowed = await publishSingle();
      expect(allowed.success, JSON.stringify(allowed)).toBe(true);

      // The control: with a French draft, French goes live and it refuses.
      await singlesOf(t).update(
        FRENCH_INVOLVED_BANNER,
        { headline: "fr", _overwrite: true },
        { overrideAccess: true, locale: "fr" }
      );
      expect((await publishSingle()).statusCode).toBe(403);
    });

    it("asks the default language when a Single's main row goes live, beside its translations", async () => {
      const t = await boot(dialect);
      // A German draft and no English translation: publishing every language
      // still puts the main row, the default language's shared content, live.
      await singlesOf(t).update(
        NO_ENGLISH,
        { headline: "de", _overwrite: true },
        { overrideAccess: true, locale: "de" }
      );
      const refused = await singlesOf(t).publishAllLocales(NO_ENGLISH, {
        overrideAccess: false,
        user: USER,
        data: { _overwrite: true },
      });
      expect(refused.success).toBe(false);
      expect(refused.statusCode).toBe(403);
    });

    it("refuses a caller who may not publish before saying which languages hold unreleased work", async () => {
      const t = await boot(dialect);
      // Published in every language, then a German edit held as a draft.
      await singlesOf(t).update(
        UNPUBLISHABLE,
        { headline: "de", status: "published", _overwrite: true },
        { overrideAccess: true, locale: "de" }
      );
      await singlesOf(t).update(
        UNPUBLISHABLE,
        { status: "published", _overwrite: true },
        { overrideAccess: true, locale: "*" }
      );
      await singlesOf(t).update(
        UNPUBLISHABLE,
        { headline: "de pending", _overwrite: true },
        { overrideAccess: true, locale: "de" }
      );
      // The control: a trusted publish of every language meets the held draft.
      const held = await singlesOf(t).update(
        UNPUBLISHABLE,
        { status: "published", _overwrite: true },
        { overrideAccess: true, locale: "*" }
      );
      expect(held.statusCode).toBe(409);

      const refused = await singlesOf(t).update(
        UNPUBLISHABLE,
        { status: "published", _overwrite: true },
        { overrideAccess: false, user: USER, locale: "*" }
      );
      expect(refused.success).toBe(false);
      expect(refused.statusCode).toBe(403);
    });

    it("asks the default language when an entry with no translation rows goes live", async () => {
      const t = await boot(dialect);
      // A draft that stores no translation row, as an entry stored before
      // its collection was localized does: its main row, the default
      // language's content, is what publishing every language puts live.
      const created = await t.nextly.create({
        collection: NO_ENGLISH_ARTICLES,
        data: { status: "draft" },
      });
      const { id } = created.item;
      if (typeof id !== "string")
        throw new TypeError("a created entry has an id");
      const translations = `dc_${NO_ENGLISH_ARTICLES}_locales`;
      const ofThisEntry = {
        and: [{ column: "_parent", op: "=" as const, value: id }],
      };
      await t.adapter.delete(translations, ofThisEntry);
      // The state the case is about: no translation row at all.
      expect(
        await t.adapter.select(translations, { where: ofThisEntry })
      ).toHaveLength(0);

      const refused = await handlerOf(t).publishAllLocales({
        collectionName: NO_ENGLISH_ARTICLES,
        entryId: id,
        overrideAccess: false,
        user: USER,
        data: { _overwrite: true },
      });
      expect(refused.success).toBe(false);
      expect(refused.statusCode).toBe(403);
    });

    it("asks every configured language when an entry reaches a localized field group", async () => {
      const t = await boot(dialect);
      // English alone in the entry's own table; the field group stores its
      // values per language in a table of its own, which those statuses do
      // not cover, so every language is asked.
      const created = await t.nextly.create({
        collection: GROUPED_ARTICLES,
        data: { heading: "en", status: "draft" },
      });
      const { id } = created.item;
      if (typeof id !== "string")
        throw new TypeError("a created entry has an id");
      asked = [];

      const refused = await handlerOf(t).publishAllLocales({
        collectionName: GROUPED_ARTICLES,
        entryId: id,
        overrideAccess: false,
        user: USER,
        data: { _overwrite: true },
      });
      expect(publishedLocales().map(question => question.locale)).toContain(
        "fr"
      );
      expect(refused.success).toBe(false);
      expect(refused.statusCode).toBe(403);
    });

    it("asks every configured language when the content reaches a localized field group inside another group", async () => {
      const t = await boot(dialect);
      // The group the entry references is not localized, but the one inside
      // it is, so its values are stored per language all the same.
      const created = await t.nextly.create({
        collection: NESTED_ARTICLES,
        data: { heading: "en", status: "draft" },
      });
      const { id } = created.item;
      if (typeof id !== "string")
        throw new TypeError("a created entry has an id");
      asked = [];
      const entry = await handlerOf(t).publishAllLocales({
        collectionName: NESTED_ARTICLES,
        entryId: id,
        overrideAccess: false,
        user: USER,
        data: { _overwrite: true },
      });
      expect(publishedLocales().map(question => question.locale)).toContain(
        "fr"
      );
      expect(entry.statusCode).toBe(403);

      await singlesOf(t).update(
        NESTED_BANNER,
        { headline: "en", _overwrite: true },
        { overrideAccess: true, locale: "en" }
      );
      const single = await singlesOf(t).publishAllLocales(NESTED_BANNER, {
        overrideAccess: false,
        user: USER,
        data: { _overwrite: true },
      });
      expect(single.statusCode).toBe(403);
      const everyLanguage = await singlesOf(t).update(
        NESTED_BANNER,
        { status: "published", _overwrite: true },
        { overrideAccess: false, user: USER, locale: "*" }
      );
      expect(everyLanguage.statusCode).toBe(403);
    });

    it("asks every language a promoted change to shared values goes live in", async () => {
      const t = await boot(dialect);
      // Live in every language, then an English edit to a shared value held
      // as a draft: promoting it changes what French shows too.
      for (const locale of ["en", "fr", "de"]) {
        await singlesOf(t).update(
          SHARED_PENDING_BANNER,
          {
            headline: locale,
            code: "live",
            status: "published",
            _overwrite: true,
          },
          { overrideAccess: true, locale }
        );
      }
      await singlesOf(t).update(
        SHARED_PENDING_BANNER,
        { code: "pending", _overwrite: true },
        { overrideAccess: true, locale: "en" }
      );
      const single = await singlesOf(t).update(
        SHARED_PENDING_BANNER,
        { status: "published", _overwrite: true },
        { overrideAccess: false, user: USER, locale: "*" }
      );
      expect(single.statusCode).toBe(403);
      const liveFrench = await singlesOf(t).get(SHARED_PENDING_BANNER, {
        locale: "fr",
        overrideAccess: true,
      });
      expect((liveFrench.data as { code?: unknown } | undefined)?.code).toBe(
        "live"
      );

      const created = await handlerOf(t).createEntry(
        {
          collectionName: SHARED_PENDING_PAGES,
          overrideAccess: true,
          locale: "en",
        },
        { title: "en", code: "live", status: "published" }
      );
      const id = (created.data as { id?: string } | undefined)?.id;
      if (typeof id !== "string")
        throw new TypeError("a created entry has an id");
      const write = (locale: string, data: Record<string, unknown>) =>
        handlerOf(t).updateEntry(
          {
            collectionName: SHARED_PENDING_PAGES,
            entryId: id,
            overrideAccess: true,
            locale,
          },
          { ...data, _overwrite: true }
        );
      await write("fr", { title: "fr", status: "published" });
      await write("de", { title: "de", status: "published" });
      await write("en", { code: "pending" });
      const entry = await handlerOf(t).updateEntry(
        {
          collectionName: SHARED_PENDING_PAGES,
          entryId: id,
          overrideAccess: false,
          user: USER,
          locale: "*",
        },
        { status: "published", _overwrite: true }
      );
      expect(entry.statusCode).toBe(403);
    });

    it("asks a language with no translation stored when publishing every language promotes a shared change", async () => {
      const t = await boot(dialect);
      // Live in English alone, with no French row, then an English edit to a
      // shared value held as a draft: promoting it changes what French shows.
      await singlesOf(t).update(
        SHARED_PENDING_BANNER,
        { headline: "en", code: "live", status: "published", _overwrite: true },
        { overrideAccess: true, locale: "en" }
      );
      await singlesOf(t).update(
        SHARED_PENDING_BANNER,
        { code: "pending", _overwrite: true },
        { overrideAccess: true, locale: "en" }
      );
      const refused = await singlesOf(t).publishAllLocales(
        SHARED_PENDING_BANNER,
        { overrideAccess: false, user: USER, data: { _overwrite: true } }
      );
      expect(refused.statusCode).toBe(403);
    });

    it("tells content that is not localized each language when it holds a localized group inside another", async () => {
      const t = await boot(dialect);
      const created = await t.nextly.create({
        collection: SHARED_NESTED,
        data: { heading: "shared", status: "draft" },
      });
      const { id } = created.item;
      if (typeof id !== "string")
        throw new TypeError("a created entry has an id");
      const entry = await handlerOf(t).publishAllLocales({
        collectionName: SHARED_NESTED,
        entryId: id,
        overrideAccess: false,
        user: USER,
        data: { _overwrite: true },
      });
      expect(entry.statusCode).toBe(403);

      await singlesOf(t).update(
        SHARED_NESTED_BANNER,
        { headline: "shared", _overwrite: true },
        { overrideAccess: true }
      );
      const single = await singlesOf(t).publishAllLocales(
        SHARED_NESTED_BANNER,
        { overrideAccess: false, user: USER, data: { _overwrite: true } }
      );
      expect(single.statusCode).toBe(403);
    });

    it("refuses a caller who may not publish an entry before saying which languages hold unreleased work", async () => {
      const t = await boot(dialect);
      // Published in English, then a German edit held as a draft.
      const created = await handlerOf(t).createEntry(
        { collectionName: HELD_PAGES, overrideAccess: true, locale: "en" },
        { title: "en", status: "published" }
      );
      const id = (created.data as { id?: string } | undefined)?.id;
      if (typeof id !== "string")
        throw new TypeError("a created entry has an id");
      await handlerOf(t).updateEntry(
        {
          collectionName: HELD_PAGES,
          entryId: id,
          overrideAccess: true,
          locale: "de",
        },
        { title: "de pending", _overwrite: true }
      );
      const publishEvery = (trusted: boolean) =>
        handlerOf(t).updateEntry(
          {
            collectionName: HELD_PAGES,
            entryId: id,
            overrideAccess: trusted,
            ...(trusted ? {} : { user: USER }),
            locale: "*",
          },
          { status: "published", _overwrite: true }
        );
      // The control: a trusted publish of every language meets the held draft.
      expect((await publishEvery(true)).statusCode).toBe(409);

      const refused = await publishEvery(false);
      expect(refused.success).toBe(false);
      expect(refused.statusCode).toBe(403);
    });

    it("asks a translation already marked published that publishing the main row exposes", async () => {
      const t = await boot(dialect);
      // English a draft, and French marked published on its own: a read goes
      // by the main row's status, so French is hidden until the main row is
      // published, and publishing every language puts it live.
      const id = await draftArticle(t, ["en", "fr"]);
      await t.nextly.update({
        collection: ARTICLES,
        id,
        locale: "fr",
        data: { status: "published", _overwrite: true },
      });
      expect(await mainStatus(t, id)).toBe("draft");
      asked = [];

      const refused = await handlerOf(t).publishAllLocales({
        collectionName: ARTICLES,
        entryId: id,
        overrideAccess: false,
        user: USER,
        data: { _overwrite: true },
      });
      expect(publishedLocales().map(question => question.locale)).toContain(
        "fr"
      );
      expect(refused.success).toBe(false);
      expect(refused.statusCode).toBe(403);
    });

    it("asks the publish rule about each language before the publish's transaction opens", async () => {
      // A rule is the app's own code and may read the database; asked on a
      // connection the publish transaction holds, its read would wait for one
      // that transaction keeps.
      const t = await boot(dialect);
      const id = await draftArticle(t, ["en", "de"]);
      for (const locale of ["en", "de"]) {
        await singlesOf(t).update(
          BANNER,
          { headline: locale, _overwrite: true },
          { overrideAccess: true, locale }
        );
      }
      recordTransactions(t);
      const publishes: Array<() => Promise<{ success: boolean }>> = [
        () =>
          handlerOf(t).publishAllLocales({
            collectionName: ARTICLES,
            entryId: id,
            overrideAccess: false,
            user: USER,
            data: { _overwrite: true },
          }),
        () =>
          handlerOf(t).updateEntry(
            {
              collectionName: ARTICLES,
              entryId: id,
              overrideAccess: false,
              user: USER,
              locale: "*",
            },
            { status: "published", _overwrite: true }
          ),
        () =>
          singlesOf(t).publishAllLocales(BANNER, {
            overrideAccess: false,
            user: USER,
            data: { _overwrite: true },
          }),
        () =>
          singlesOf(t).update(
            BANNER,
            { status: "published", _overwrite: true },
            { overrideAccess: false, user: USER, locale: "*" }
          ),
      ];
      for (const publish of publishes) {
        order = [];
        expect((await publish()).success).toBe(true);
        expect(order).toContain("ask");
        expect(order).toContain("transaction");
        expect(order.lastIndexOf("ask")).toBeLessThan(
          order.indexOf("transaction")
        );
      }
    });

    it("refuses with a conflict, publishing nothing, a language that goes live after the rule was asked", async () => {
      const t = await boot(dialect);
      const created = await t.nextly.create({
        collection: GROWING_ARTICLES,
        // A title too, as above: the publish below must be refused by the
        // rule's conflict, not by the title's required rule (#6010).
        data: { title: "en", heading: "en", status: "draft" },
      });
      const { id } = created.item;
      if (typeof id !== "string")
        throw new TypeError("a created entry has an id");
      // As the rule answers, a French draft lands: under the lock, French is
      // going live and was never asked about.
      const draftFrench = async () => {
        await t.nextly.update({
          collection: GROWING_ARTICLES,
          id,
          locale: "fr",
          data: { heading: "fr", _overwrite: true },
        });
      };

      onFirstAsk = draftFrench;
      const publishAll = await handlerOf(t).publishAllLocales({
        collectionName: GROWING_ARTICLES,
        entryId: id,
        overrideAccess: false,
        user: USER,
        data: { _overwrite: true },
      });
      expect(publishAll.success).toBe(false);
      expect(publishAll.statusCode).toBe(409);
      expect(
        (
          await handlerOf(t).getEntry({
            collectionName: GROWING_ARTICLES,
            entryId: id,
            overrideAccess: true,
          })
        ).data
      ).toMatchObject({ status: "draft" });

      // The write to every language that publishes, the same way. French is a
      // draft already, so a German draft is what lands this time.
      onFirstAsk = async () => {
        await t.nextly.update({
          collection: GROWING_ARTICLES,
          id,
          locale: "de",
          data: { heading: "de", _overwrite: true },
        });
      };
      const everyLanguage = await handlerOf(t).updateEntry(
        {
          collectionName: GROWING_ARTICLES,
          entryId: id,
          overrideAccess: false,
          user: USER,
          locale: "*",
        },
        { status: "published", _overwrite: true }
      );
      expect(everyLanguage.success).toBe(false);
      expect(everyLanguage.statusCode).toBe(409);
    });

    it("answers an entry deleted after the rule was asked as missing, not as a refusal", async () => {
      const t = await boot(dialect);
      const created = await t.nextly.create({
        collection: GROWING_ARTICLES,
        // A title too, as above: the publish below must be refused by the
        // rule's conflict, not by the title's required rule (#6010).
        data: { title: "en", heading: "en", status: "draft" },
      });
      const { id } = created.item;
      if (typeof id !== "string")
        throw new TypeError("a created entry has an id");
      // As the rule answers, the entry goes, so the lock finds no row: the
      // comparison has nothing to read and the caller is told it is gone.
      onFirstAsk = async () => {
        await t.nextly.delete({ collection: GROWING_ARTICLES, id });
      };

      const everyLanguage = await handlerOf(t).updateEntry(
        {
          collectionName: GROWING_ARTICLES,
          entryId: id,
          overrideAccess: false,
          user: USER,
          locale: "*",
        },
        { status: "published", _overwrite: true }
      );
      expect(everyLanguage.success).toBe(false);
      expect(everyLanguage.statusCode).toBe(404);
    });

    it("refuses a Single's publish of every language with a conflict when a language goes live after the rule was asked", async () => {
      const t = await boot(dialect);
      await singlesOf(t).update(
        GROWING_BANNER,
        { headline: "en", _overwrite: true },
        { overrideAccess: true, locale: "en" }
      );
      const draftIn = (locale: string) => async () => {
        await singlesOf(t).update(
          GROWING_BANNER,
          { headline: locale, _overwrite: true },
          { overrideAccess: true, locale }
        );
      };

      onFirstAsk = draftIn("fr");
      const publishAll = await singlesOf(t).publishAllLocales(GROWING_BANNER, {
        overrideAccess: false,
        user: USER,
        data: { _overwrite: true },
      });
      expect(publishAll.success).toBe(false);
      expect(publishAll.statusCode).toBe(409);

      onFirstAsk = draftIn("de");
      const everyLanguage = await singlesOf(t).update(
        GROWING_BANNER,
        { status: "published", _overwrite: true },
        { overrideAccess: false, user: USER, locale: "*" }
      );
      expect(everyLanguage.success).toBe(false);
      expect(everyLanguage.statusCode).toBe(409);
    });

    it("tells a publish of content stored the same in every language every language", async () => {
      // Not localized, on a site with languages: publishing it puts the same
      // values live in every language, French included, so a rule refusing
      // anything that involves French refuses it.
      const t = await boot(dialect);
      const created = await t.nextly.create({
        collection: SHARED_ARTICLES,
        data: { heading: "shared", status: "draft" },
      });
      const { id } = created.item;
      if (typeof id !== "string")
        throw new TypeError("a created entry has an id");
      const entry = await handlerOf(t).publishAllLocales({
        collectionName: SHARED_ARTICLES,
        entryId: id,
        overrideAccess: false,
        user: USER,
        data: { _overwrite: true },
      });
      expect(entry.success).toBe(false);
      expect(entry.statusCode).toBe(403);

      await singlesOf(t).update(
        SHARED_BANNER,
        { headline: "shared", _overwrite: true },
        { overrideAccess: true }
      );
      const single = await singlesOf(t).publishAllLocales(SHARED_BANNER, {
        overrideAccess: false,
        user: USER,
        data: { _overwrite: true },
      });
      expect(single.success).toBe(false);
      expect(single.statusCode).toBe(403);
    });

    it("refuses a caller who may not publish a Single before saying its translations are not ready", async () => {
      const t = await boot(dialect);
      // Its translations table gone before anything is written, as before a
      // migration has run: a write the caller may make is refused with what to
      // run to repair it.
      await t.adapter.executeQuery(
        `DROP TABLE IF EXISTS single_${UNPUBLISHABLE}_locales`
      );
      const publishEvery = (trusted: boolean) =>
        singlesOf(t).update(
          UNPUBLISHABLE,
          { status: "published", _overwrite: true },
          trusted
            ? { overrideAccess: true, locale: "*" }
            : { overrideAccess: false, user: USER, locale: "*" }
        );
      // The control: a trusted publish of every language meets the repair
      // message, so the state the case is about holds.
      expect((await publishEvery(true)).statusCode).toBe(409);

      const refused = await publishEvery(false);
      expect(refused.success).toBe(false);
      expect(refused.statusCode).toBe(403);
    });

    it("answers an entry's publish of every language as not ready when its translations table is dropped after boot", async () => {
      const t = await boot(dialect);
      const created = await t.nextly.create({
        collection: ARTICLES,
        data: { heading: "en", status: "draft" },
      });
      const { id } = created.item;
      if (typeof id !== "string")
        throw new TypeError("a created entry has an id");
      // Dropped once the boot has resolved the table as ready, as a tool
      // outside the app drops it while the app runs.
      await t.adapter.executeQuery(
        `DROP TABLE IF EXISTS dc_${ARTICLES}_locales`
      );
      const publishEvery = () =>
        handlerOf(t).updateEntry(
          {
            collectionName: ARTICLES,
            entryId: id,
            overrideAccess: true,
            locale: "*",
          },
          { status: "published", _overwrite: true }
        );
      const first = await publishEvery();
      expect(first.success).toBe(false);
      expect(first.statusCode).toBe(409);
      // Asked again, it is still refused as not ready, never as a server
      // error. That the verdict itself is forgotten is pinned by the readiness
      // unit tests (`companionFoundMissing`).
      expect((await publishEvery()).statusCode).toBe(409);
    });

    it("answers an entry's create as not ready when its translations table is dropped after boot", async () => {
      const t = await boot(dialect);
      await t.adapter.executeQuery(
        `DROP TABLE IF EXISTS dc_${ARTICLES}_locales`
      );
      const created = await handlerOf(t).createEntry(
        { collectionName: ARTICLES, overrideAccess: true, locale: "en" },
        { heading: "en", status: "draft" }
      );
      expect(created.success).toBe(false);
      expect(created.statusCode).toBe(409);
    });

    /** An entry with an English draft, and a spy on the publish-only work. */
    async function beforePublishWork(
      dialect: TestDialect,
      work: [object, string]
    ) {
      const t = await boot(dialect);
      const created = await t.nextly.create({
        collection: ARTICLES,
        data: { heading: "en", status: "draft" },
      });
      const { id } = created.item;
      if (typeof id !== "string")
        throw new TypeError("a created entry has an id");
      await singlesOf(t).update(
        BANNER,
        { headline: "en", _overwrite: true },
        { overrideAccess: true, locale: "en" }
      );
      const spy = vi.spyOn(work[0] as never, work[1] as never);
      return { t, id, spy };
    }

    it("asks the publish grant of an entry's every-language write before the languages going live are read", async () => {
      const { t, id, spy } = await beforePublishWork(dialect, [
        CollectionMutationService.prototype,
        "languagesToPublish",
      ]);
      const write = (user: typeof USER) =>
        handlerOf(t).updateEntry(
          {
            collectionName: ARTICLES,
            entryId: id,
            overrideAccess: false,
            user,
            locale: "*",
          },
          { status: "published", _overwrite: true }
        );

      expect((await write(EDITOR)).statusCode).toBe(403);
      expect(spy).not.toHaveBeenCalled();
      // The control: a caller holding the grant reaches that work.
      await write(USER);
      expect(spy).toHaveBeenCalled();
    });

    it("asks the publish grant of publishing every language of an entry before the languages going live are read", async () => {
      const { t, id, spy } = await beforePublishWork(dialect, [
        CollectionMutationService.prototype,
        "languagesToPublish",
      ]);
      const publishAll = (user: typeof USER) =>
        handlerOf(t).publishAllLocales({
          collectionName: ARTICLES,
          entryId: id,
          overrideAccess: false,
          user,
          data: { _overwrite: true },
        });

      expect((await publishAll(EDITOR)).statusCode).toBe(403);
      expect(spy).not.toHaveBeenCalled();
      await publishAll(USER);
      expect(spy).toHaveBeenCalled();
    });

    it("refuses a caller with no user before the languages going live are read", async () => {
      // No one unsigned ever publishes, so the grant fails closed for them.
      const { t, id, spy } = await beforePublishWork(dialect, [
        CollectionMutationService.prototype,
        "languagesToPublish",
      ]);

      const refused = await handlerOf(t).publishAllLocales({
        collectionName: ARTICLES,
        entryId: id,
        overrideAccess: false,
        data: { _overwrite: true },
      });

      expect(refused.success).toBe(false);
      expect(spy).not.toHaveBeenCalled();
    });

    it("asks the publish grant of a Single's every-language write before the languages going live are read", async () => {
      const { t, spy } = await beforePublishWork(dialect, [
        SingleMutationService.prototype,
        "languagesToPublish",
      ]);
      const write = (user: typeof USER) =>
        singlesOf(t).update(
          BANNER,
          { status: "published", _overwrite: true },
          { overrideAccess: false, user, locale: "*" }
        );

      expect((await write(EDITOR)).statusCode).toBe(403);
      expect(spy).not.toHaveBeenCalled();
      await write(USER);
      expect(spy).toHaveBeenCalled();
    });

    it("asks the publish grant of publishing every language of a Single before its lifecycle is resolved", async () => {
      const { t, spy } = await beforePublishWork(dialect, [
        SinglePublishAllService.prototype,
        "resolveLifecycle",
      ]);
      const publishAll = (user: typeof USER) =>
        singlesOf(t).publishAllLocales(BANNER, {
          overrideAccess: false,
          user,
          data: { _overwrite: true },
        });

      expect((await publishAll(EDITOR)).statusCode).toBe(403);
      expect(spy).not.toHaveBeenCalled();
      await publishAll(USER);
      expect(spy).toHaveBeenCalled();
    });

    it("refuses a caller who may not publish an entry before the work only a publish needs", async () => {
      const t = await boot(dialect);
      const created = await t.nextly.create({
        collection: UNPUBLISHABLE_ARTICLES,
        data: { heading: "en", status: "draft" },
      });
      const { id } = created.item;
      if (typeof id !== "string")
        throw new TypeError("a created entry has an id");
      // The field groups' readiness, which only a publish goes on to need,
      // failing: a caller refused the publish never reaches it.
      const readiness = vi
        .spyOn(
          t.getService("fieldGroupDataService"),
          "assertLocalizedFieldGroupsWritable"
        )
        .mockRejectedValue(new Error("field groups unavailable"));
      const publishAll = (trusted: boolean) =>
        handlerOf(t).publishAllLocales({
          collectionName: UNPUBLISHABLE_ARTICLES,
          entryId: id,
          ...(trusted
            ? { overrideAccess: true }
            : { overrideAccess: false, user: USER }),
          data: { _overwrite: true },
        });

      const refused = await publishAll(false);
      expect(refused.success).toBe(false);
      expect(refused.statusCode).toBe(403);
      expect(readiness).not.toHaveBeenCalled();
      // The control: a trusted publish of every language meets the failure.
      await publishAll(true).catch(() => undefined);
      expect(readiness).toHaveBeenCalled();
    });

    it("refuses a caller who may not publish a Single before the work only a publish needs", async () => {
      const t = await boot(dialect);
      await singlesOf(t).update(
        UNPUBLISHABLE,
        { headline: "en", _overwrite: true },
        { overrideAccess: true, locale: "en" }
      );
      // The field groups' readiness, which only a publish goes on to need,
      // failing: a caller refused the publish never reaches it.
      vi.spyOn(
        t.getService("fieldGroupDataService"),
        "assertLocalizedFieldGroupsWritable"
      ).mockRejectedValue(new Error("field groups unavailable"));
      const publishAll = (trusted: boolean) =>
        singlesOf(t).publishAllLocales(
          UNPUBLISHABLE,
          trusted
            ? { overrideAccess: true, data: { _overwrite: true } }
            : { overrideAccess: false, user: USER, data: { _overwrite: true } }
        );
      // The control: a trusted publish of every language meets the failure.
      await expect(publishAll(true)).rejects.toMatchObject({
        code: "INTERNAL_ERROR",
      });

      const refused = await publishAll(false);
      expect(refused.success).toBe(false);
      expect(refused.statusCode).toBe(403);
    });

    it("asks the default language when a Single's every-language publish promotes its pending English change", async () => {
      const t = await boot(dialect);
      // Live in every language, then an English edit held as a draft: English
      // is already published, but publishing every language puts the edit live.
      for (const locale of ["en", "fr", "de"]) {
        await singlesOf(t).update(
          PENDING_BANNER,
          { headline: locale, status: "published", _overwrite: true },
          { overrideAccess: true, locale }
        );
      }
      await singlesOf(t).update(
        PENDING_BANNER,
        { headline: "en pending", _overwrite: true },
        { overrideAccess: true, locale: "en" }
      );
      const liveEnglish = async () =>
        (
          (
            await singlesOf(t).get(PENDING_BANNER, {
              locale: "en",
              overrideAccess: true,
            })
          ).data as { headline?: unknown } | undefined
        )?.headline;
      expect(await liveEnglish()).toBe("en");

      const everyLanguage = await singlesOf(t).update(
        PENDING_BANNER,
        { status: "published", _overwrite: true },
        { overrideAccess: false, user: USER, locale: "*" }
      );
      expect(everyLanguage.success).toBe(false);
      expect(everyLanguage.statusCode).toBe(403);
      expect(await liveEnglish()).toBe("en");
      // Publishing every language, which promotes it too, answers the same.
      const publishAll = await singlesOf(t).publishAllLocales(PENDING_BANNER, {
        overrideAccess: false,
        user: USER,
        data: { _overwrite: true },
      });
      expect(publishAll.statusCode).toBe(403);
      expect(await liveEnglish()).toBe("en");

      // The control: a trusted publish of every language puts the edit live.
      const trusted = await singlesOf(t).update(
        PENDING_BANNER,
        { status: "published", _overwrite: true },
        { overrideAccess: true, locale: "*" }
      );
      expect(trusted.success).toBe(true);
      expect(await liveEnglish()).toBe("en pending");
    });

    it("asks the default language when an entry's every-language publish promotes its pending English change", async () => {
      const t = await boot(dialect);
      // Live in every language, then an English edit held as a draft.
      const created = await handlerOf(t).createEntry(
        { collectionName: PENDING_PAGES, overrideAccess: true, locale: "en" },
        { title: "en", status: "published" }
      );
      const id = (created.data as { id?: string } | undefined)?.id;
      if (typeof id !== "string")
        throw new TypeError("a created entry has an id");
      const write = (locale: string, data: Record<string, unknown>) =>
        handlerOf(t).updateEntry(
          {
            collectionName: PENDING_PAGES,
            entryId: id,
            overrideAccess: true,
            locale,
          },
          { ...data, _overwrite: true }
        );
      await write("fr", { title: "fr", status: "published" });
      await write("de", { title: "de", status: "published" });
      await write("en", { title: "en pending" });
      const liveEnglish = async () =>
        (
          (
            await handlerOf(t).getEntry({
              collectionName: PENDING_PAGES,
              entryId: id,
              overrideAccess: true,
              locale: "en",
            })
          ).data as { title?: unknown } | null
        )?.title;
      expect(await liveEnglish()).toBe("en");

      const everyLanguage = await handlerOf(t).updateEntry(
        {
          collectionName: PENDING_PAGES,
          entryId: id,
          overrideAccess: false,
          user: USER,
          locale: "*",
        },
        { status: "published", _overwrite: true }
      );
      expect(everyLanguage.success).toBe(false);
      expect(everyLanguage.statusCode).toBe(403);
      expect(await liveEnglish()).toBe("en");

      // The control: a trusted publish of every language puts the edit live.
      const trusted = await write("*", { status: "published" });
      expect(trusted.success).toBe(true);
      expect(await liveEnglish()).toBe("en pending");
    });
  }
);
