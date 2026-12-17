/**
 * The SEO plugin's page checks in the page builder: the problems its own
 * check found on the page being edited, listed under Search in the builder's
 * Page checks, each fixed where the problem list fixes it.
 *
 * Nothing new is checked here, and the page the editor posts is not read:
 * the items are the problem list's own, as the person editing may read it,
 * narrowed to the page and language asked about. The list checks each page
 * again once it is saved (`watchSaves`), so the items follow the page's
 * last save. The list is read as the dashboard's SEO card reads it, handed
 * a person rather than a route's caller: the types they may read are core's
 * answer for them, each entry is read as them, and a redirect chain, which
 * the list names only to site-wide SEO, is left out here as it is there. A
 * problem whose fix is in the page's SEO tab opens that tab in the page's
 * Details; any other is listed with no fix.
 *
 * Registered through the page builder's `pageChecks` service from this
 * plugin's `init`, so the page builder knows nothing of this plugin.
 *
 * @module problems/page-check-provider
 */
import type { PluginContext } from "@nextlyhq/plugin-sdk";
import type {
  PageCheckFinding,
  PageCheckProvider,
  PageCheckProviderService,
  PageCheckRequest,
} from "@nextlyhq/plugin-sdk/blocks";

import { PAGE_BUILDER_PLUGIN } from "../resolver/design-level";

import { checkedInTurn, problemList, type ProblemChecks } from "./check";
import {
  KIND_TEXT,
  seoTabIdOf,
  type Problem,
  type ProblemSubject,
} from "./contract";
import { readableTypesOf, readerAs, readsAs } from "./reader";

/** Who the page is checked for: the person editing it. */
type CheckAccess = Parameters<PageCheckProvider["check"]>[1]["access"];

/** The provider's id among a site's page check providers. */
const SEO_PAGE_CHECKS_ID = "seo";

/** Whether a problem's page is a Single's or a collection entry's. */
function kindOf(subject: ProblemSubject): "collection" | "single" {
  return subject.type?.startsWith("single:") === true ? "single" : "collection";
}

/** One problem as a finding under Search, in the problem list's own words. */
export function findingOfProblem(problem: Problem): PageCheckFinding {
  const { fix } = problem;
  return {
    part: problem.kind,
    what: problem.what,
    why: KIND_TEXT[problem.kind].explain,
    todo: problem.action,
    // Fixed in the page's SEO tab: the page's own, which the builder shows
    // in the page's Details.
    ...(fix.place === "page" && fix.tab === "seo"
      ? { fix: { settingsTab: seoTabIdOf(kindOf(problem.subject)) } }
      : {}),
  };
}

/**
 * Whether `problem` is about the page asked about, in its language: a
 * problem names a language only where it is not the site's default.
 */
function isAbout(
  problem: Problem,
  page: PageCheckRequest,
  entryId: string,
  defaultLanguage: string
): boolean {
  const { type, id, locale } = problem.subject;
  const asked = page.locale === defaultLanguage ? undefined : page.locale;
  return type === page.collection && id === entryId && locale === asked;
}

/**
 * How long the page's own check is waited for: the page builder gives a
 * provider ten seconds in all, and the list is read after it.
 */
const OWN_CHECK_WAIT_MS = 6000;

/**
 * Once the check the page's last save started has finished, or the wait
 * has run out: a save starts its check without waiting on it, so the items
 * asked for just after a save are the saved page's, not what the list found
 * before it.
 */
async function afterOwnCheck(type: string, id: string): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    checkedInTurn(type, id),
    new Promise<void>(resolve => {
      timer = setTimeout(resolve, OWN_CHECK_WAIT_MS);
    }),
  ]);
  clearTimeout(timer);
}

/** The page's problems, as the problem list shows them to `access`'s person. */
async function pageFindings(
  ctx: PluginContext,
  checks: ProblemChecks,
  page: PageCheckRequest,
  access: CheckAccess
): Promise<PageCheckFinding[]> {
  const entryId = page.entryId;
  // A page not saved yet has not been checked.
  if (entryId === null) return [];
  // Asked as the person, an API key's scope kept, so its grants decide.
  const types = await readableTypesOf(
    {
      user: access.user,
      ...(access.authenticatedScope === undefined
        ? {}
        : { authenticatedScope: access.authenticatedScope }),
    },
    checks
  );
  if (!types.has(page.collection)) return [];
  await afterOwnCheck(page.collection, entryId);
  // Each entry read in the language edited, as a read rule may read a
  // translated field.
  const reads = readsAs(ctx.services.collections, {
    ...access,
    ...(page.locale === undefined ? {} : { locale: page.locale }),
  });
  const reader = readerAs(reads, types, false);
  const { problems } = await problemList(ctx, checks, reader);
  const defaultLanguage = await ctx.publicAddresses.defaultLanguage();
  return problems
    .filter(problem => isAbout(problem, page, entryId, defaultLanguage))
    .map(findingOfProblem);
}

/** The SEO plugin's page check provider, reading through its own context. */
export function seoPageChecks(
  ctx: PluginContext,
  checks: ProblemChecks
): PageCheckProvider {
  return {
    id: SEO_PAGE_CHECKS_ID,
    group: "search",
    check: (page, { access }) => pageFindings(ctx, checks, page, access),
  };
}

/**
 * Register the provider with the page builder's `pageChecks` service, where
 * the page builder runs: without it there is no Page checks list to add to.
 */
export function registerSeoPageChecks(
  ctx: PluginContext,
  checks: ProblemChecks
): void {
  const service = ctx.services.plugins[PAGE_BUILDER_PLUGIN]?.pageChecks as
    | PageCheckProviderService
    | undefined;
  service?.register(seoPageChecks(ctx, checks));
}
