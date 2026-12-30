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

/** The language asked for, where one is: one the site has, which a read takes any other for its own. */
export function languageOf(
  def: Definition,
  locale: string | undefined
): { locale?: string } {
  if (locale === undefined) return {};
  const known = def.requireInstalled().locales();
  if (known.includes(locale)) return { locale };
  throw NextlyError.validation({
    errors: [
      {
        path: "locale",
        code: "UNKNOWN_LANGUAGE",
        message:
          known.length === 0
            ? "This site keeps its content in one language, so no other can be asked for."
            : `This is not one of the site's languages: ${known.join(", ")}.`,
      },
    ],
  });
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

/** A page as the person reads it, the draft that waits in place where they may see it. */
export async function pageRow(
  context: PlanContext,
  def: Definition,
  { id, locale }: { readonly id: string; readonly locale?: string | undefined }
): Promise<Record<string, unknown>> {
  let found: unknown;
  try {
    found = await contentOf(context).findByID({
      collection: slugsOf(def).pages,
      id,
      ...languageOf(def, locale),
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

/** A page nobody has put a block on. */
export const emptyPage = (): BlockDocument => ({
  formatVersion: DOCUMENT_FORMAT_VERSION,
  kind: "page",
  nodes: [],
});

/**
 * The blocks of `row`, each at its block's present version, as the editor opens them: what a coding
 * tool is shown is what the blocks' descriptions say, and what it sends back is compared with it.
 */
export function documentIn(row: unknown, def: Definition): BlockDocument {
  const stored = blocksDocumentOf(row, PAGES_CONTENT_FIELD);
  return stored === null
    ? emptyPage()
    : migrateDocument(stored, def.blocks.migrationSource()).doc;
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
