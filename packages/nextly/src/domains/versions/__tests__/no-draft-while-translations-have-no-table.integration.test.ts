/**
 * Between a field becoming translatable and its migration, a collection or Single declares
 * translations whose table is not there. No save by somebody the rules are asked about is taken in
 * that state, so none of them is shown a waiting draft: not by a read, nor by a preview link they
 * made, nor as part of a page that embeds it. They are answered with what every visitor sees.
 *
 * Each case is asked with the table there first, where everybody who may save is shown the draft.
 */
import { afterAll, beforeAll, expect, it } from "vitest";

import {
  grantTo,
  userWhoMay,
} from "../../../__tests__/fixtures/permission-holders";
import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import { signPreviewToken } from "../../../auth/preview/preview-token";
import { defineCollection, defineSingle, text } from "../../../config";
import { describeEachDialect } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { previewDraftGate } from "../../../runtime/preview/preview-draft-gate";
import { PREVIEW_SCOPE_COOKIE } from "../../../runtime/preview/preview-route";
import { previewSingleDraftGate } from "../../../runtime/preview/preview-single-draft-gate";
import { createContentRoute } from "../../../runtime/routing/content-route";
import { createSingleRoute } from "../../../runtime/routing/single-route";
import type { AccessRuleContext } from "../../../shared/types/access";
import { forgetCompanionReadiness } from "../../i18n/runtime/companion-readiness";

// Written for per-language storage, as every installation runs it (`storage-layout`).
perLanguageStorageSuite();

const SECRET = "no-table-for-translations-secret-32-chars!!";
const EDITOR = "notable-editor";
const PAGES = "notable_pages";

const own =
  (field: string) =>
  ({ user }: AccessRuleContext) => ({ [field]: { equals: user?.id ?? "" } });

/** The update rules, `mine` where the entry's field holds the editor's id. */
const RULES = {
  translated_mine: { update: own("region"), region: EDITOR, area: "x" },
  translated_not_mine: { update: own("region"), region: "x", area: "x" },
  shared_mine: { update: own("area"), region: "x", area: EDITOR },
  shared_not_mine: { update: own("area"), region: "x", area: "x" },
  always: { update: () => true, region: "x", area: "x" },
  no_rule: { update: undefined, region: "x", area: "x" },
} as const;
type Rule = keyof typeof RULES;
const RULE_NAMES = Object.keys(RULES) as Rule[];
/** A Single's rule answers yes or no, never a filter. */
const SINGLE_RULES = ["always", "no_rule"] as const;
const MAY_SAVE = new Set<Rule>([
  "translated_mine",
  "shared_mine",
  "always",
  "no_rule",
]);

/**
 * What the editor's own save is refused with, of a translated field and of a shared one: for the
 * missing table where the rule lets them save, and by the rule where it does not. A rule on a
 * translated value matches nobody meanwhile.
 */
const waits = { translated: "CONFLICT", shared: "CONFLICT" };
const refused = { translated: "FORBIDDEN", shared: "FORBIDDEN" };
const SAVES: Record<Rule, { translated: string; shared: string }> = {
  translated_mine: refused,
  translated_not_mine: refused,
  shared_mine: waits,
  shared_not_mine: refused,
  always: waits,
  no_rule: waits,
};
const SINGLE_SAVES = waits;

const entrySlug = (rule: Rule) => `notable_${rule}`;
const singleSlug = (rule: Rule) => `notable_single_${rule}`;

const kept = (update: unknown) => ({
  status: true,
  localized: true,
  versions: { drafts: true },
  access: { read: () => true, ...(update ? { update } : {}) },
  fields: [
    text({ name: "title" }),
    text({ name: "region" }),
    text({ name: "area", localized: false }),
  ],
});

describeEachDialect("translations whose table is not there yet", dialect => {
  let t: TestNextly;
  const editor = { overrideAccess: false, user: { id: EDITOR, roles: [] } };
  const trusted = { overrideAccess: true };

  beforeAll(async () => {
    const collections = RULE_NAMES.map(entrySlug);
    const singles = SINGLE_RULES.map(singleSlug);
    t = await createTestNextly({
      dialect,
      seedPublic: true,
      localization: { locales: ["en", "de"], defaultLocale: "en" },
      collections: [
        defineCollection({ slug: PAGES, ...kept(() => true) } as never),
        ...RULE_NAMES.map(rule =>
          defineCollection({
            slug: entrySlug(rule),
            ...kept(RULES[rule].update),
          } as never)
        ),
      ],
      singles: SINGLE_RULES.map(rule =>
        defineSingle({
          slug: singleSlug(rule),
          ...kept(RULES[rule].update),
        } as never)
      ),
    });
    const slugs = [PAGES, ...collections, ...singles];
    await userWhoMay(t, EDITOR, "read", slugs);
    await grantTo(t, EDITOR, "update", slugs);
  }, 180_000);
  afterAll(async () => {
    await t?.destroy();
  });

  /** Takes the translations table of an entry's collection or a Single away. */
  async function dropTranslations(table: string): Promise<void> {
    const quoted = dialect === "mysql" ? `\`${table}\`` : `"${table}"`;
    await (
      t.adapter as unknown as { executeQuery(sql: string): Promise<unknown> }
    ).executeQuery(`DROP TABLE ${quoted}`);
    forgetCompanionReadiness(t.adapter);
  }

  const carrying = async (
    scope: Parameters<typeof signPreviewToken>[0],
    embeddedDrafts = false
  ) => {
    const { token } = await signPreviewToken(scope, SECRET, {
      generation: 1,
      minter: EDITOR,
      ttlSeconds: 600,
      ...(embeddedDrafts ? { embeddedDrafts: true } : {}),
    });
    return {
      secret: SECRET,
      generation: 1,
      cookies: async () => ({
        get: (name: string) =>
          name === PREVIEW_SCOPE_COOKIE
            ? { value: encodeURIComponent(token) }
            : undefined,
      }),
    };
  };

  /** What a call is answered with: a title, or the code it is refused with. */
  const answered = (call: Promise<unknown>) =>
    call.then(
      answer =>
        (answer as { title?: unknown } | null)?.title ?? answer ?? "nothing",
      (error: { code?: string; digest?: string }) =>
        error.code ?? error.digest ?? String(error)
    );

  const title = (drawn: { title?: unknown }) => drawn.title ?? "no title";

  /** Whether a page that embeds the entry may draw its draft. */
  async function embedded(collection: string, id: string) {
    const { item } = (await t.nextly.create({
      collection: PAGES,
      ...trusted,
      data: { title: "page", status: "published" },
    } as never)) as unknown as { item: { id: string } };
    const grant = await previewDraftGate({
      ...(await carrying({ collection: PAGES, entryId: item.id }, true)),
      redirectTo: () => "/page",
    })({ collection: PAGES, slug: "page" });
    if (grant === false) throw new Error("the page's own link opens it");
    return grant.embeddedDrafts?.allows(collection, id);
  }

  it.each(RULE_NAMES)("an entry whose update rule is %s", async rule => {
    const collection = entrySlug(rule);
    const { region, area } = RULES[rule];
    const slug = `page-${rule.replaceAll("_", "-")}`;
    const { item } = (await t.nextly.create({
      collection,
      ...trusted,
      data: { title: "live", slug, region, area, status: "published" },
    } as never)) as unknown as { item: { id: string } };
    const { id } = item;
    const save = (who: object, data: object) =>
      t.nextly.update({
        collection,
        id,
        ...who,
        data: { _overwrite: true, ...data },
      } as never);
    await save(trusted, { title: "waiting" });

    const page = createContentRoute({
      collections: [collection],
      nextly: t.nextly,
      render: title,
      draft: previewDraftGate({
        ...(await carrying({ collection, entryId: id })),
        redirectTo: () => "/seen",
      }),
    } as never);
    const visitor = createContentRoute({
      collections: [collection],
      nextly: t.nextly,
      render: title,
    } as never);
    const params = { params: { slug: [slug] } } as never;
    const look = async () => ({
      read: await answered(
        t.nextly.findByID({ collection, id, ...editor, draft: true } as never)
      ),
      link: await answered(page.ContentPage(params)),
      embedded: await embedded(collection, id),
    });

    const shown = MAY_SAVE.has(rule);
    const draft = shown ? "waiting" : "live";
    expect(await look()).toEqual({ read: draft, link: draft, embedded: shown });

    await dropTranslations(`dc_${collection}_locales`);

    const live = await answered(
      t.nextly.findByID({ collection, id, ...editor } as never)
    );
    expect(await look()).toEqual({
      read: live,
      link: await answered(visitor.ContentPage(params)),
      embedded: false,
    });
    expect({
      translated: await answered(save(editor, { title: "saved" })),
      shared: await answered(save(editor, { area: "saved" })),
    }).toEqual(SAVES[rule]);
  });

  it.each(SINGLE_RULES)("a Single whose update rule is %s", async rule => {
    const slug = singleSlug(rule);
    const save = (who: object, data: object) =>
      t.nextly.updateSingle({
        slug,
        ...who,
        data: { _overwrite: true, ...data },
      } as never);
    await save(trusted, { title: "live", status: "published" });
    await save(trusted, { title: "waiting" });

    const shared = { slug, nextly: t.nextly, render: title };
    const page = createSingleRoute({
      ...shared,
      draft: previewSingleDraftGate(
        await carrying({ kind: "single", single: slug })
      ),
    } as never);
    const visitor = createSingleRoute(shared as never);
    const look = async () => ({
      read: await answered(
        t.nextly.findSingle({ slug, ...editor, draft: true } as never)
      ),
      link: await answered(page.SinglePage()),
    });
    expect(await look()).toEqual({ read: "waiting", link: "waiting" });

    await dropTranslations(`single_${slug}_locales`);

    expect(await look()).toEqual({
      read: await answered(t.nextly.findSingle({ slug, ...editor } as never)),
      link: await answered(visitor.SinglePage()),
    });
    expect({
      translated: await answered(save(editor, { title: "saved" })),
      shared: await answered(save(editor, { area: "saved" })),
    }).toEqual(SINGLE_SAVES);
  });
});
