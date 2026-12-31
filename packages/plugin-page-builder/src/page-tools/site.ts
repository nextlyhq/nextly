/**
 * What the operations a coding tool builds pages with read of the started site: the person's own
 * handle to its content, the plugin's collections as the site named them, and one page as that
 * person may read it.
 *
 * Every read of content goes through the handle the run was given, which is held to the person (or
 * the API key) it acts for, so nothing here decides who may see what.
 *
 * Loaded when one of the operations runs, never with the plugin.
 *
 * @module page-tools/site
 */
import {
  DEFAULT_LIMITS,
  DOCUMENT_FORMAT_VERSION,
  isPlainRecord,
  migrateDocument,
  type BlockDocument,
  type DocumentLimits,
} from "@nextlyhq/blocks-engine";
import {
  getCachedNextly,
  NextlyError,
  type OperationDefinition,
} from "@nextlyhq/plugin-sdk";

import { LAYOUTS_SLUG } from "../collections/layouts";
import { PAGES_CONTENT_FIELD, PAGES_SLUG } from "../collections/pages";
import { PATTERNS_SLUG } from "../collections/patterns";
import { blocksDocumentOf } from "../composition-route-kit";
import { storedWhile } from "../fields/stored-look";
import type { Definition } from "../plugin-definition/state";
import type { SiteStyleData } from "../site-style";
import { loadSiteStyle } from "../site-style-load";

/** What an operation's own code is given when it runs. */
export type RunContext = Parameters<OperationDefinition["run"]>[0];

/** What it is given while its run is planned. */
export type PlanContext = Parameters<
  NonNullable<OperationDefinition["plan"]>
>[0];

/** The person's handle to the site's content. */
export type Content = NonNullable<PlanContext["site"]>["nextly"];

/** What core's check found of a change this person may make. */
type CheckedPage = Extract<
  Awaited<ReturnType<Content["fields"]["check"]>>,
  { kind: "checked" }
>;

/** A page by its ID, and the language it is asked for in, where one is. */
interface PageAsked {
  readonly id: string;
  readonly locale?: string | undefined;
}

/** The handle the run was given, which a door that serves content always gives. */
export function contentOf({ site }: PlanContext): Content {
  if (site === null) {
    throw NextlyError.internal({
      logContext: { reason: "page-tools-without-site" },
    });
  }
  return site.nextly;
}

/** The plugin's own slugs, under the names the site gave them. */
export interface PageSlugs {
  readonly pages: string;
  readonly patterns: string;
  readonly layouts: string;
}

/** The slugs of the started site; refused before the plugin has started. */
export function slugsOf(def: Definition): PageSlugs {
  const { site } = def.state;
  if (site === null) {
    throw NextlyError.internal({
      logContext: { reason: "page-tools-before-start" },
    });
  }
  const own = site.collections;
  return {
    pages: own[PAGES_SLUG] ?? PAGES_SLUG,
    patterns: own[PATTERNS_SLUG] ?? PATTERNS_SLUG,
    layouts: own[LAYOUTS_SLUG] ?? LAYOUTS_SLUG,
  };
}

/**
 * The fields of a page that have a value for each language, of those the person may read. What isn't
 * among them is the same in every language.
 */
export async function keptPerLanguage(
  context: PlanContext,
  def: Definition
): Promise<string[]> {
  const described = await contentOf(context).fields.describe({
    collection: slugsOf(def).pages,
  });
  return described.kind === "described"
    ? described.source.fields.flatMap(({ name, translated }) =>
        translated === true ? [name] : []
      )
    : [];
}

const refusedLanguage = (code: string, message: string): NextlyError =>
  NextlyError.validation({ errors: [{ path: "locale", code, message }] });

/**
 * The language asked for, where one is: one the site has, which a read takes any other for its own,
 * and only where the pages' blocks are kept per language. Where every language shares them, a change
 * asked for in one would be a change of all.
 */
export async function languageOf(
  context: PlanContext,
  def: Definition,
  locale: string | undefined
): Promise<{ locale?: string }> {
  if (locale === undefined) return {};
  const known = def.requireInstalled().locales();
  if (!known.includes(locale)) {
    throw refusedLanguage(
      "UNKNOWN_LANGUAGE",
      known.length === 0
        ? "This site keeps its content in one language, so no other can be asked for."
        : `This is not one of the site's languages: ${known.join(", ")}.`
    );
  }
  const perLanguage = await keptPerLanguage(context, def);
  if (perLanguage.includes(PAGES_CONTENT_FIELD)) return { locale };
  throw refusedLanguage(
    "SAME_IN_EVERY_LANGUAGE",
    "A page's blocks are the same in every language on this site, so a change of them shows in all of them. Leave locale out."
  );
}

/** Whether a read answered that the person gets nothing of it: it isn't there, or isn't theirs. */
export const isNotTheirs = (error: unknown): boolean =>
  NextlyError.isNotFound(error) || NextlyError.isForbidden(error);

/** The one answer for a page that isn't there and one the person may not read. */
export const noSuchPage = (): NextlyError =>
  NextlyError.notFound({
    message: "There is no page with this ID that you may read.",
    logContext: { reason: "page-tools-no-such-page" },
  });

/**
 * A page as the person reads it, the draft that waits in place where they may see it. The site's read
 * hooks have made of it what they make of every read, so a change is never made to this
 * (`storedRow` has its blocks as they are stored).
 */
export async function pageRow(
  context: PlanContext,
  def: Definition,
  { id, locale }: PageAsked
): Promise<Record<string, unknown>> {
  const language = await languageOf(context, def, locale);
  let found: unknown;
  try {
    found = await contentOf(context).findByID({
      collection: slugsOf(def).pages,
      id,
      ...language,
      draft: true,
      status: "all",
      depth: 0,
      showHiddenFields: false,
      fallbackLocale: false,
    });
  } catch (error) {
    throw isNotTheirs(error) ? noSuchPage() : error;
  }
  if (typeof found !== "object" || found === null) throw noSuchPage();
  return found as Record<string, unknown>;
}

/**
 * What core's check says of saving `data` in the page `id`, asked as the person who would save it:
 * refused where they may not, or may read no such page.
 */
export async function checkedAs(
  context: PlanContext,
  def: Definition,
  { id, locale }: PageAsked,
  data: Record<string, unknown>
): Promise<CheckedPage> {
  const checked = await contentOf(context).fields.check({
    collection: slugsOf(def).pages,
    id,
    ...(await languageOf(context, def, locale)),
    data,
    // As a save has them judged: who may change what, and what the page has already.
    typesToldOfSave: true,
  });
  switch (checked.kind) {
    case "checked":
      return checked;
    case "not-allowed":
      throw NextlyError.forbidden({
        publicData: { draftRefusal: "not-allowed" },
        logContext: { reason: "page-tools-not-allowed" },
      });
    default:
      throw noSuchPage();
  }
}

/** A page nobody has put a block on. */
export const emptyPage = (): BlockDocument => ({
  formatVersion: DOCUMENT_FORMAT_VERSION,
  kind: "page",
  nodes: [],
});

/**
 * The blocks of a page as they are stored, its waiting draft in place, as a row that holds them alone:
 * refused where the person may not change the page. None where they may not read its blocks, which the
 * check of their change then says.
 */
export async function storedRow(
  context: PlanContext,
  def: Definition,
  of: PageAsked
): Promise<Record<string, unknown>> {
  const stored = await storedWhile(() =>
    checkedAs(context, def, of, { [PAGES_CONTENT_FIELD]: emptyPage() })
  );
  return stored?.kind === "value"
    ? { [PAGES_CONTENT_FIELD]: stored.value }
    : {};
}

/** Whether `nodes` is a list of blocks all the way down: each with its ID and props, and lists in its slots. */
function areBlocks(nodes: unknown): boolean {
  const lists: unknown[] = [nodes];
  while (lists.length > 0) {
    const list = lists.pop();
    if (!Array.isArray(list)) return false;
    for (const node of list as unknown[]) {
      if (!isPlainRecord(node) || typeof node.id !== "string") return false;
      if (!isPlainRecord(node.props)) return false;
      if (node.slots === undefined) continue;
      if (!isPlainRecord(node.slots)) return false;
      for (const inside of Object.values(node.slots)) lists.push(inside);
    }
  }
  return true;
}

/**
 * The blocks of `row`, each at its block's present version, as the editor opens them: what a coding
 * tool is shown is what the blocks' descriptions say, and what it sends back is compared with it.
 * Refused where something is there that can't be read as blocks: read without it, that would go with
 * the first change.
 */
export function documentIn(
  row: Readonly<Record<string, unknown>>,
  def: Definition
): BlockDocument {
  const stored = blocksDocumentOf(row, PAGES_CONTENT_FIELD);
  if (stored !== null && areBlocks(stored.nodes)) {
    return migrateDocument(stored, def.blocks.migrationSource()).doc;
  }
  const value = row[PAGES_CONTENT_FIELD];
  if (value === undefined || value === null || value === "") return emptyPage();
  throw NextlyError.conflict({
    reason: "state",
    message:
      "What this page holds can't be read as blocks, so it is neither shown nor changed here. A person looks at it in the admin.",
    logContext: { reason: "page-tools-unreadable-content" },
  });
}

/** How large a page of this site may be: the bounds its pages are saved and drawn under. */
export const limitsOf = (def: Definition): DocumentLimits =>
  def.opts.limits ?? DEFAULT_LIMITS;

/** The design as every visitor's page is drawn with it, whoever asks. */
export async function designOf(def: Definition): Promise<SiteStyleData> {
  return loadSiteStyle({
    nextly: await getCachedNextly(),
    ...(def.opts.siteStyle === undefined
      ? {}
      : { defaults: def.opts.siteStyle }),
    blocks: def.blocks,
  });
}

/** Where the admin opens a page, after a sign-in. */
export const adminPathOf = (def: Definition, id: string): string =>
  `/admin/collections/${slugsOf(def).pages}/${encodeURIComponent(id)}`;

/** `value` where it is text, for a field a read may leave out. */
export const textIn = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined;
