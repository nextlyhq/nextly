/**
 * The Variables panel's routes: how widely each variable is used and where,
 * and removing the ones the site added that nothing uses.
 *
 * A variable (design token) is used by a document whose blocks or page
 * settings name it in a `$token` reference, by a shared style whose own
 * styles name it, and by a block type whose own default styles
 * (`baseStyles`) name it; the last two count whether or not any page applies
 * the style or places the block. Each of them names it too through `var()`
 * of the custom property it is written under, as a shadow's colour is kept,
 * and another variable's value can name it so; every question here asks for
 * both (`variablesAsked`), under the site's prefix. Documents are read from the variable usage
 * index (`token-usage`), through the same listing the shared-style counts
 * are read from, so a count, its split by kind and the where-used list cannot
 * disagree. Shared styles are read from the site style as the compiler
 * merges it: the code's and the stored ones. Block types are read from the
 * block registry the pages are rendered with.
 *
 * ## One check, on every path
 *
 * {@link refuseVariablesInUse} is the one in-use check. The remove route
 * makes it just before its write, and the site-style Single makes it on any
 * other write that drops a variable (`site-style-storage`), so the Variables
 * panel's whole-section save, an undo and an import are refused alike. These
 * are the early, friendly refusals, naming the document where they can.
 *
 * ## What serializes it with a first use
 *
 * The composition graph lock (`composition-graph-lock`). A page write that
 * ADDS a reference to a variable the site does not define is refused
 * (`fields/token-reference-judgement`), but that validation runs before the
 * page's transaction, so it is made again inside it, under the lock, against
 * the site's variables read then (`composition-rejudge`). Every write of the
 * site style that drops a variable, this route's included, takes the same
 * lock inside its own transaction and reads the stored documents once more
 * under it (`site-style-removal-lock`); a use found refuses the write, which
 * is rolled back whole. So the two are judged one after the other: a page
 * that got the lock first has committed when the removal reads, and refuses
 * it; one that comes after waits for the removal to commit, and is refused
 * its first use of a variable now gone.
 *
 * The site-style write is made with the version of the read the check
 * judged, so a change to the shared styles or the variables in between
 * refuses the write rather than being overwritten; the removal then reads
 * again, judges again on what is stored now, and removes only its variables
 * from that ({@link stale-retry}).
 *
 * ## What isn't closed
 *
 * A reference held in a blocks value inside a repeater's rows or a
 * field-group instance: the validation does not judge those, and a page
 * write changing only them does not take the lock.
 *
 * @module variables-routes
 */
import {
  MAX_TOKEN_NAME_LENGTH,
  type DocumentLimits,
  type SiteTokenSet,
} from "@nextlyhq/blocks-engine";
import {
  getCachedNextly,
  NextlyError,
  respondDoc,
  respondMutation,
  type PluginRouteContext,
} from "@nextlyhq/plugin-sdk";
import { z } from "nextly/zod";

import { documentVersionOf, withVersionFrom } from "./document-version";
import { withDesignSystemRight } from "./fields/role-rights";
import {
  VARIABLE_CLEAN_UP_ROUTE_PATH,
  VARIABLE_ID_PARAM,
  VARIABLE_PAGE_PARAM,
  VARIABLE_REMOVE_ROUTE_PATH,
  VARIABLE_TOGETHER_PARAM,
  VARIABLE_UNCOUNTED_ROUTE_PATH,
  VARIABLE_USAGE_GROUPS_MAX,
  VARIABLE_USAGE_IDS_MAX,
  VARIABLE_USAGE_ROUTE_PATH,
  VARIABLE_WHERE_USED_ROUTE_PATH,
  SHARED_STYLE_WHERE_USED_MAX,
  SHARED_STYLE_WHERE_USED_PAGES_MAX,
  type VariableRemoveRequest,
  type VariablesTogetherUsage,
  type VariablesUncountedResponse,
  type VariablesUsageResponse,
  type VariableUsage,
  type VariableUseItem,
} from "./library-contract";
import {
  firstReadableWithin,
  REMOVAL_COUNT_MS,
  refuseStoredUses,
  stoppedByIfGiven,
  storedUsesOf,
  type StillUsed,
  type StoredDocuments,
  type StoredUse,
} from "./shared-style-rescan";
import type { SharedStyleUsageKind } from "./shared-style-usage-contract";
import { usageOf } from "./shared-style-usage-here";
import {
  invalidRequest,
  jsonBody,
  listingOf,
  mayCountSharedStyleUsage,
  namedDocumentsReader,
  namedSingleReader,
  NOTHING_FOUND,
  readableUses,
  removalRefusalOf,
  respondWithUsesPage,
  siteStylePermission,
  usageRefusals,
  type ReadNamedDocuments,
  type ReadNamedSingle,
  type SharedStyleUsageSource,
  type UsageReason,
} from "./shared-styles-routes";
import type { SiteStyleData } from "./site-style";
import {
  SITE_STYLE_SLUG,
  VARIABLE_REMOVE_WRITE_CONTEXT,
  sharedStylesOverCode,
  siteTokensOverCode,
  storedVariables,
  suppliedVariableIds,
  type NamedVariable,
  type VariablesInUseCheck,
} from "./site-style-storage";
import { siteTextReasons, siteTextRowsUsing } from "./site-text-uses";
import { retryOnStale } from "./stale-retry";
import { readStoredJson } from "./stored-json";
import {
  blockDefaultsUsing,
  sharedStylesUsing,
  tokenUsageOf,
  usageKeysOf,
  variablesAsked,
  variablesUsing,
  type BlockTypeDefaults,
  type VariablesAsked,
} from "./token-usage";
import {
  type UncoveredPage,
  type UncoveredPages,
  variablesOnUncoveredPages,
} from "./uncovered-pages";
import type { DocumentsUsing } from "./usage-count";
import { indexIsWhole, indexStillCounting } from "./usage-index-health";
import {
  cleanUpVariables,
  type CleanUpEach,
  type RemovedOne,
} from "./variables-clean-up";
import { takenFrom, withoutVariables } from "./variables-without";

/** A variable's identity, as the engine bounds one it can write. */
const IDENTITY = z.string().min(1).max(MAX_TOKEN_NAME_LENGTH);

const RemoveBody = z.strictObject({
  ids: z.array(IDENTITY).min(1).max(VARIABLE_USAGE_IDS_MAX),
});

/**
 * The stored documents' own answer to whether some variables are still used:
 * the one shape a shared style's removal asks too. Its `uses` is asked by
 * usage key, a variable's identity and its property's key alike
 * (`variablesAsked`), since only the asker knows the site's prefix. Without
 * `firstReadable` the check is made for a write whose author cannot be
 * asked, and no document is named.
 */
export type StillUsedVariables = StillUsed;

/** The block types registered now, as the pages are rendered with them. */
export type RegisteredBlocks = () => readonly BlockTypeDefaults[];

/**
 * What the in-use check reads: the usage index, the registered block types,
 * and the stored documents.
 */
export interface VariableUseSources {
  readonly usage: SharedStyleUsageSource;
  readonly blocks: RegisteredBlocks;
  readonly stillUsed: StillUsedVariables;
  /**
   * The pages the usage index does not cover, read where it cannot become
   * whole; without them, such an index refuses every removal.
   */
  readonly uncovered?: UncoveredPages;
}

/**
 * The reasons the site's shared styles give against removing each variable:
 * the one reading both the in-use check here and the site style's write
 * under the composition graph lock (`site-style-removal-lock`) refuse by.
 */
export function sharedStyleReasons(
  removable: readonly NamedVariable[],
  classes: readonly unknown[],
  asked: VariablesAsked
): UsageReason[] {
  const using = sharedStylesUsing(classes, asked);
  return removable.flatMap(({ id, name }) => {
    const styles = using.get(id);
    if (styles === undefined) return [];
    const names = styles.map(style => style.name).join(", ");
    return [
      {
        id,
        message: `${name} is used by the shared ${styles.length === 1 ? "style" : "styles"} ${names}.`,
        used: true,
      },
    ];
  });
}

/**
 * The reasons the registered block types give against removing each
 * variable: a type whose own default styles name it changes every instance of
 * it, on every page placing one, once the variable is gone.
 */
function blockDefaultReasons(
  removable: readonly NamedVariable[],
  blocks: readonly BlockTypeDefaults[],
  asked: VariablesAsked
): UsageReason[] {
  const using = blockDefaultsUsing(blocks, asked);
  return removable.flatMap(({ id, name }) => {
    const types = using.get(id);
    if (types === undefined) return [];
    const labels = types.map(type => type.label).join(", ");
    const style =
      types.length === 1 ? "block's default style" : "blocks' default styles";
    return [
      { id, message: `${name} is used by the ${labels} ${style}.`, used: true },
    ];
  });
}

/**
 * The reasons the site's other variables give against removing each
 * variable: one whose own value names it through `var()`, as a shadow
 * variable names its colour, changes once it is gone. `variables` is the
 * site's variables as the write leaves them, every tier merged, which the
 * in-use check and the site style's write under the composition graph lock
 * (`site-style-removal-lock`) both refuse by.
 */
export function variableReasons(
  removable: readonly NamedVariable[],
  variables: SiteTokenSet,
  asked: VariablesAsked
): UsageReason[] {
  const using = variablesUsing(variables, asked);
  return removable.flatMap(({ id, name }) => {
    const naming = using.get(id);
    if (naming === undefined) return [];
    const names = naming.map(variable => variable.name).join(", ");
    const noun = naming.length === 1 ? "variable" : "variables";
    return [
      { id, message: `${name} is used by the ${noun} ${names}.`, used: true },
    ];
  });
}

/**
 * The variables asked about, as `variables` writes them: the one question
 * every read and check here asks (`variablesAsked`), under the site's prefix.
 */
function askedOf(
  identities: readonly string[],
  variables: Pick<SiteTokenSet, "prefix">
): VariablesAsked {
  return variablesAsked(identities, variables.prefix);
}

/** Two listings of one variable's uses as one: each document once. */
function mergedListing(a: DocumentsUsing, b: DocumentsUsing): DocumentsUsing {
  const byCollection = new Map<
    string,
    { ids: Set<string>; unnamed: number; single?: true }
  >();
  for (const listing of [a, b]) {
    for (const entry of listing.collections) {
      const key = `${entry.single === true ? "single" : "collection"}:${entry.collection}`;
      const held = byCollection.get(key) ?? {
        ids: new Set<string>(),
        unnamed: 0,
        ...(entry.single === true ? { single: true as const } : {}),
      };
      const named = entry.documents.filter(
        (document): document is string => document !== null
      );
      for (const document of named) held.ids.add(document);
      // A row naming no document is one nobody can tell apart from another,
      // so the two listings' counts of them are not added: the larger stands.
      held.unnamed = Math.max(
        held.unnamed,
        entry.documents.length - named.length
      );
      byCollection.set(key, held);
    }
  }
  return {
    collections: [...byCollection.entries()].map(([key, held]) => ({
      collection: key.slice(key.indexOf(":") + 1),
      documents: [
        ...held.ids,
        ...Array.from({ length: held.unnamed }, () => null),
      ],
      ...(held.single === true ? { single: true as const } : {}),
    })),
    complete: a.complete && b.complete,
  };
}

/**
 * The variable usage index, asked about variables as the site writes them:
 * each identity's listing is the documents recorded under any of its keys
 * (`variablesAsked`), in one read of the index however many are asked. A
 * key the read did not answer for is one it cannot vouch for, so the
 * listing is then not complete.
 */
function variableUsageSource(
  usage: SharedStyleUsageSource,
  variables: Pick<SiteTokenSet, "prefix">
): SharedStyleUsageSource {
  return {
    ...usage,
    documentsUsingEach: async (ids, health) => {
      const asked = askedOf(ids, variables);
      const byKey = await usage.documentsUsingEach(asked.keys, health);
      const listings = new Map<string, DocumentsUsing>();
      for (const key of asked.keys) {
        const found = byKey.get(key) ?? NOTHING_FOUND;
        for (const id of asked.identitiesIn([key])) {
          const held = listings.get(id);
          listings.set(
            id,
            held === undefined ? found : mergedListing(held, found)
          );
        }
      }
      return listings;
    },
  };
}

/**
 * What the pages the index does not cover say against removing `removable`,
 * read from their stored text within the removal's time box
 * (`REMOVAL_COUNT_MS`): each variable used on one, by name, with the page
 * named where the caller may open it, or the first page not read in time or
 * not readable at all, or that the pages could not all be listed in time.
 * Nothing on a clear answer.
 */
export async function uncoveredReasons(
  removable: readonly NamedVariable[],
  pages: UncoveredPages,
  namer: Pick<StillUsedVariables, "firstReadable">,
  variables: Pick<SiteTokenSet, "prefix">,
  now: () => number = () => Date.now()
): Promise<UsageReason[]> {
  const outcome = await variablesOnUncoveredPages({
    asked: askedOf(
      removable.map(variable => variable.id),
      variables
    ),
    pages,
    deadline: now() + REMOVAL_COUNT_MS,
    now,
  });
  if (outcome.kind === "clear") return [];
  // The refusal is decided; naming its pages is held to a box of its own, the
  // removal's length, shared by every page it names, so a stalled lookup of
  // a title cannot hold the refusal past it. Not the read's box: a page left
  // unread because that box ran out would otherwise never be named.
  const namingEnds = now() + REMOVAL_COUNT_MS;
  const named = (pagesOf: readonly UncoveredPage[]) =>
    pagesNamed(pagesOf, namer, namingEnds - now());
  const them = removable.length === 1 ? "the variable" : "the variables";
  if (outcome.kind === "unlisted") {
    // Not every uncovered page is known yet, so none can be named: the
    // refusal says the list itself did not finish within the box.
    return [
      {
        message: `The pages to check for ${them} could not all be listed in time, so nothing can be removed until they are. Try again shortly.`,
        used: false,
      },
    ];
  }
  if (outcome.kind === "unread") {
    const page = await named([outcome.page]);
    return [
      {
        message: `${page} could not be read to check whether it uses ${them}, so nothing can be removed until it is. Try again shortly.`,
        used: false,
      },
    ];
  }
  const reasons: UsageReason[] = [];
  for (const { id, name } of removable) {
    const pagesUsing = outcome.uses.get(id);
    if (pagesUsing === undefined) continue;
    reasons.push({
      id,
      message: `${name} is used on ${await named(pagesUsing)}.`,
      used: true,
    });
  }
  return reasons;
}

/**
 * What the pages the usage index does not cover say of some variables, for
 * the Colours tab's clean-up on a site whose index stays a floor: the ones
 * found on such a page, every variable asked in one pass, read within the
 * removal's time box (`REMOVAL_COUNT_MS`) by the removal's own reading
 * (`variablesOnUncoveredPages`). `checked` false where a page was not listed
 * or read in that time, so nothing is called unused on a guess.
 */
export async function checkUncountedVariables(
  ids: readonly string[],
  pages: UncoveredPages,
  variables: Pick<SiteTokenSet, "prefix">,
  now: () => number = () => Date.now()
): Promise<VariablesUncountedResponse> {
  const outcome = await variablesOnUncoveredPages({
    asked: askedOf(ids, variables),
    pages,
    deadline: now() + REMOVAL_COUNT_MS,
    now,
  });
  if (outcome.kind === "unread" || outcome.kind === "unlisted") {
    return { checked: false };
  }
  return {
    checked: true,
    used: outcome.kind === "clear" ? [] : [...outcome.uses.keys()].sort(),
  };
}

/**
 * Pages named as a refusal names them: the first the caller may open by its
 * title, then how many more; counted alone where none can be named, or none
 * was named within `ms`.
 */
async function pagesNamed(
  pages: readonly UncoveredPage[],
  namer: Pick<StillUsedVariables, "firstReadable">,
  ms: number
): Promise<string> {
  const named = await firstReadableWithin(
    namer,
    pages.map(page => ({
      kind: page.scope,
      slug: page.entity,
      id: page.entityKey,
    })),
    ms
  );
  const first = named.answered ? named.title : undefined;
  const count = pages.length;
  if (first === undefined) return count === 1 ? "1 page" : `${count} pages`;
  return count === 1 ? first : `${first} and ${count - 1} more`;
}

/**
 * Refuse removing variables any of which is still used: the one in-use check
 * for every path that removes one.
 *
 * In order, each read only once the cheaper ones found nothing: the usage
 * index must be whole and count no document for any of them, and no shared
 * style (`classes`, the site's as merged), no registered block type's own
 * default styles and no other variable's value (`variables`, the site's as
 * the write leaves them) may name one; then the stored documents themselves
 * are read, since an index zero is not proof. Every one of them is asked for
 * each variable's identity and the custom property `variables` writes it
 * under (`variablesAsked`). `pathOf` says where each variable's issue is
 * filed: its identity for the route, the section for a write of the Single.
 */
export async function refuseVariablesInUse(
  removable: readonly NamedVariable[],
  classes: readonly unknown[],
  variables: SiteTokenSet,
  sources: VariableUseSources,
  pathOf: (id: string) => string
): Promise<void> {
  if (removable.length === 0) return;
  const ids = removable.map(variable => variable.id);
  const asked = askedOf(ids, variables);
  const uncovered = sources.uncovered;
  const reasons = [
    ...(await usageRefusals(
      removable,
      variableUsageSource(sources.usage, variables),
      "variable",
      uncovered === undefined
        ? undefined
        : judged =>
            uncoveredReasons(judged, uncovered, sources.stillUsed, variables)
    )),
    ...sharedStyleReasons(removable, classes, asked),
    ...blockDefaultReasons(removable, sources.blocks(), asked),
    ...variableReasons(removable, variables, asked),
  ];
  if (reasons.length > 0) {
    throw removalRefusalOf(reasons, { variableIds: ids }, pathOf);
  }
  // The stored documents' own answer, read past the index, last before the
  // write, for every key the variables are asked by; the site style's write
  // asks it again under the lock.
  await refuseStoredUses(
    ids,
    {
      ...sources.stillUsed,
      uses: (_ids, signal) => sources.stillUsed.uses(asked.keys, signal),
    },
    "variableIds"
  );
}

/** The variables a usage read asks about: one or more, at most one page. */
function usageIds(url: string): string[] {
  const ids = [...new Set(new URL(url).searchParams.getAll(VARIABLE_ID_PARAM))];
  const parsed = z
    .array(IDENTITY)
    .min(1)
    .max(VARIABLE_USAGE_IDS_MAX)
    .safeParse(ids);
  if (!parsed.success) {
    throw invalidRequest(
      `Name between 1 and ${VARIABLE_USAGE_IDS_MAX} variables with ?id=.`
    );
  }
  return parsed.data;
}

/**
 * One group a usage read counts together, as written: the positions of its
 * variables among the read's `id` parameters, a page of them at most.
 */
const TOGETHER = z.string().regex(/^\d{1,3}(?:,\d{1,3}){0,49}$/);

/**
 * The groups a usage read counts together, each as its variables'
 * identities, once each; none where none are asked. Refused where one names
 * a position no `id` holds, or there are more than a page of groups.
 */
function togetherIds(url: string): string[][] | undefined {
  const params = new URL(url).searchParams;
  const asked = params.getAll(VARIABLE_TOGETHER_PARAM);
  if (asked.length === 0) return undefined;
  const ids = params.getAll(VARIABLE_ID_PARAM);
  const parsed = z
    .array(TOGETHER)
    .max(VARIABLE_USAGE_GROUPS_MAX)
    .safeParse(asked);
  const groups = (parsed.success ? parsed.data : []).map(group =>
    group.split(",").flatMap(at => ids[Number(at)] ?? [])
  );
  const whole = groups.every(
    (group, at) => group.length === asked[at]?.split(",").length
  );
  if (!parsed.success || !whole) {
    throw invalidRequest(
      `Name up to ${VARIABLE_USAGE_GROUPS_MAX} groups with ?together=, each the positions of its variables among the ids, from 0.`
    );
  }
  return groups.map(group => [...new Set(group)]);
}

/**
 * How many documents a group's variables are used in together, each once:
 * their listings merged as one variable's keys are, then counted as each
 * variable's are. Numbers alone.
 */
function togetherUsage(
  group: readonly string[],
  found: ReadonlyMap<string, DocumentsUsing>,
  kindOf: (collection: string) => SharedStyleUsageKind
): VariablesTogetherUsage {
  const merged = group
    .map(id => found.get(id) ?? NOTHING_FOUND)
    .reduce(mergedListing);
  const { documents, byKind, complete } = usageOf(merged, kindOf);
  return { documents, byKind, complete };
}

/**
 * The site style as the compiler merges it, read for a request: its shared
 * styles, and its variables with the prefix they are written under.
 */
export type SiteStyleNow = () => Promise<{
  readonly classes: readonly unknown[];
  readonly variables: SiteTokenSet;
}>;

/**
 * How widely each variable asked about is used, with the index's health and
 * whether this caller may ask for a count now. Counts name no document.
 */
export async function readVariableUsage(
  req: Request,
  ctx: Pick<PluginRouteContext, "caller" | "self">,
  usage: SharedStyleUsageSource,
  siteStyle: SiteStyleNow,
  blocks: RegisteredBlocks
): Promise<VariablesUsageResponse> {
  const ids = usageIds(req.url);
  const together = togetherIds(req.url);
  const health = await usage.health();
  // One site-style read, and one index read for the whole page of variables,
  // each asked as the site writes them.
  const site = await siteStyle();
  const asked = askedOf(ids, site.variables);
  const found = await variableUsageSource(
    usage,
    site.variables
  ).documentsUsingEach(ids, health);
  const styles = sharedStylesUsing(site.classes, asked);
  const defaults = blockDefaultsUsing(blocks(), asked);
  // The variables whose own values name each one through `var()`: the
  // relation a removal is refused by, so the filter and the refusal agree.
  const naming = variablesUsing(site.variables, asked);
  // The Site text rows using each, by the reading a removal is refused by.
  const rowsUsing = siteTextRowsUsing(site.variables);
  // Built from entries, so an identity like `__proto__` is an own key.
  const variables: Record<string, VariableUsage> = Object.fromEntries(
    ids.map(id => [
      id,
      {
        ...usageOf(found.get(id) ?? NOTHING_FOUND, collection =>
          usage.kindOf(collection)
        ),
        sharedStyles: (styles.get(id) ?? []).map(style => style.id).sort(),
        // In type order already, as the walk reads the registry.
        blockDefaults: (defaults.get(id) ?? []).map(block => block.type),
        variables: (naming.get(id) ?? []).map(variable => variable.id),
        siteText: rowsUsing(id),
      },
    ])
  );
  return {
    whole: indexIsWhole(health),
    counting: indexStillCounting(health),
    mayCount: await mayCountSharedStyleUsage(ctx),
    variables,
    // Only where asked, so an older reader's answer is as it was.
    ...(together === undefined
      ? {}
      : {
          together: together.map(group =>
            togetherUsage(group, found, collection => usage.kindOf(collection))
          ),
        }),
  };
}

/**
 * What a where-used read asks for: one variable, and which page of its uses.
 * The page's upper bound depends on the site, so it is asked after the
 * places beside the documents are read ({@link variableUsesPagesMax}).
 */
const WhereUsedQuery = z.object({
  id: IDENTITY,
  page: z.coerce.number().int().min(1).default(1),
});

/**
 * The last page a variable's where-used list can reach: every document one
 * usage listing can name, which is what bounds a shared style's list, and
 * the places beside them that this site has, twenty to a page.
 */
export function variableUsesPagesMax(placesBesideDocuments: number): number {
  const documents =
    SHARED_STYLE_WHERE_USED_PAGES_MAX * SHARED_STYLE_WHERE_USED_MAX;
  return Math.ceil(
    (documents + placesBesideDocuments) / SHARED_STYLE_WHERE_USED_MAX
  );
}

/** Shared styles in id order, two looks of one id in block-type order. */
function byIdThenType(a: VariableUseItem, b: VariableUseItem): number {
  const ids = a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  if (ids !== 0) return ids;
  const left = a.blockType ?? "";
  const right = b.blockType ?? "";
  return left < right ? -1 : left > right ? 1 : 0;
}

/**
 * The places a variable is used, a page of twenty at a time: the shared
 * styles naming it, by id, then the block types whose default styles name
 * it, by type, then the documents, read as the caller so only readable ones
 * are named and the rest counted in `meta.hiddenCount`.
 */
export async function readVariableUses(
  req: Request,
  usage: SharedStyleUsageSource,
  readers: { named: ReadNamedDocuments; single: ReadNamedSingle },
  siteStyle: SiteStyleNow,
  blocks: RegisteredBlocks,
  siteStyleSlug: string
): Promise<Response> {
  const params = new URL(req.url).searchParams;
  const parsed = WhereUsedQuery.safeParse({
    id: params.get(VARIABLE_ID_PARAM) ?? undefined,
    page: params.get(VARIABLE_PAGE_PARAM) ?? undefined,
  });
  if (!parsed.success) {
    throw invalidRequest(
      "Name the variable with ?id=, and a page from 1 with ?page=."
    );
  }
  const { id, page } = parsed.data;
  const { classes, variables } = await siteStyle();
  const asked = askedOf([id], variables);
  const styles: VariableUseItem[] = (
    sharedStylesUsing(classes, asked).get(id) ?? []
  )
    .map(style => ({
      id: style.id,
      title: style.name,
      collection: siteStyleSlug,
      kind: "shared-style" as const,
      // A look's type, without which two types' own looks of one id could
      // not be told apart, nor the right one opened.
      ...(style.blockType === undefined ? {} : { blockType: style.blockType }),
    }))
    .sort(byIdThenType);
  // In type order already, as the walk reads the registry.
  const defaults: VariableUseItem[] = (
    blockDefaultsUsing(blocks(), asked).get(id) ?? []
  ).map(block => ({
    id: block.type,
    title: block.label,
    collection: "",
    kind: "block-default" as const,
  }));
  if (page > variableUsesPagesMax(styles.length + defaults.length)) {
    throw invalidRequest(
      "That page is past the last place a variable can be used."
    );
  }
  const keyed = variableUsageSource(usage, variables);
  const found = await listingOf(keyed, id, await usage.health());
  const { readable, hidden } = await readableUses(found, usage, readers);
  return respondWithUsesPage<VariableUseItem>(
    [...styles, ...defaults, ...readable],
    page,
    { hidden, complete: found.complete }
  );
}

/** The stored tokens section, as stored, and the version of the read. */
export interface VariableRead {
  /** The stored section, unknown keys kept; empty when nothing is stored. */
  readonly section: Record<string, unknown>;
  /** The site's shared styles as merged, for the in-use check. */
  readonly classes: readonly unknown[];
  /**
   * The site's variables with `section` as its stored tokens, every tier
   * merged (`siteTokensOverCode`), for the in-use check.
   */
  readonly variablesWith: (section: Record<string, unknown>) => SiteTokenSet;
  /** The Single's version as read; absent from a server that issues none. */
  readonly rev: string | undefined;
}

/** The stored tokens section, read and written as the remove route needs it. */
export interface VariableStore {
  read(): Promise<VariableRead>;
  /**
   * Store the section, with the version of the read it was made from, and
   * answer the document as the write left it, read as {@link read} reads it.
   */
  write(
    section: Record<string, unknown>,
    from: VariableRead
  ): Promise<VariableRead>;
}

/**
 * What the stored section says against removing each variable: supplied by
 * the site's code (it can be reset, not removed). One the site does not store
 * is refused outright, as an id the caller made up.
 */
function storedRefusals(
  ids: readonly string[],
  section: Record<string, unknown>,
  supplied: ReadonlySet<string>
): { reasons: string[]; removable: NamedVariable[] } {
  const stored = storedVariables(section);
  const reasons: string[] = [];
  const removable: NamedVariable[] = [];
  for (const id of ids) {
    const variable = stored.get(id);
    if (supplied.has(id)) {
      reasons.push(
        `${variable?.name ?? id} is defined in the site's code, so it can be reset but not removed.`
      );
    } else if (variable === undefined) {
      throw NextlyError.notFound({
        message: "There is no variable with this id.",
        logContext: { variableId: id },
      });
    } else {
      removable.push(variable);
    }
  }
  return { reasons, removable };
}

/**
 * Remove variables the site added that nothing uses: every check on what the
 * server reads just before the write, never on what the panel showed. One
 * refusal refuses the whole request, so nothing is half removed; the
 * clean-up asks it one variable at a time (`variables-clean-up`).
 *
 * The write itself reads the stored documents once more, inside its own
 * transaction and under the composition graph lock
 * (`site-style-removal-lock`): a page saved while the removal ran, that uses
 * one of the variables, refuses it there as in use, and the write is rolled
 * back whole, so nothing is removed and nothing has to be put back.
 *
 * A write refused because the Single was saved meanwhile is made again on
 * what is stored then: the stored section and the in-use check are judged
 * again, a shared style saved meanwhile that names a variable included, and
 * only these variables are taken out of the newest section.
 */
export async function removeVariables(
  req: Request,
  store: VariableStore,
  supplied: ReadonlySet<string>,
  // The in-use check alone: the stored documents are read again by the
  // write's own transaction, not by the route after it.
  checks: Pick<VariableRemovalChecks, "inUse">
): Promise<Response> {
  const parsed = RemoveBody.safeParse(await jsonBody(req));
  if (!parsed.success) {
    throw invalidRequest(
      `Name between 1 and ${VARIABLE_USAGE_IDS_MAX} variables to remove, by id.`
    );
  }
  const ids = [
    ...new Set(parsed.data.ids),
  ] satisfies VariableRemoveRequest["ids"];
  await removeStoredVariables(ids, store, supplied, checks);
  return respondMutation(
    ids.length === 1
      ? "The variable was removed."
      : `${ids.length} variables were removed.`,
    { ids }
  );
}

/**
 * The removal itself, of every variable in `ids` or none, as
 * {@link removeVariables} describes it: what it took out of the section it
 * wrote from, and the section it wrote. Throws the refusal.
 */
async function removeStoredVariables(
  ids: readonly string[],
  store: VariableStore,
  supplied: ReadonlySet<string>,
  checks: Pick<VariableRemovalChecks, "inUse">
): Promise<RemovedOne> {
  const gone = new Set(ids);
  return retryOnStale(
    () => store.read(),
    async read => {
      const { reasons, removable } = storedRefusals(
        ids,
        read.section,
        supplied
      );
      const after = withoutVariables(read.section, gone);
      // The site's variables as the write leaves them: the code's Site text
      // rows with the stored ones over them, as every page draws them.
      const merged = read.variablesWith(after);
      reasons.push(
        ...siteTextReasons(removable, merged).map(reason => reason.message)
      );
      if (reasons.length > 0) {
        throw NextlyError.conflict({
          reason: "state",
          message: `Nothing was removed. ${[...new Set(reasons)].join(" ")}`,
          logContext: { variableIds: ids },
        });
      }
      // Judged against the same set, so a variable removed beside the one
      // its value names is not its use.
      await checks.inUse(removable, read.classes, merged);
      // Written with the read's version, so what it stored is `after`.
      await store.write(after, read);
      return { taken: takenFrom(read.section, gone), section: after };
    }
  );
}

/** The slice of the Direct API the store reads and writes the Single through. */
interface VariableDirectApi {
  findSingle(args: { slug: string; overrideAccess: boolean }): Promise<unknown>;
  updateSingle(args: {
    slug: string;
    data: Record<string, unknown>;
    overrideAccess: boolean;
    context: Record<string, unknown>;
    user?: { id: string };
  }): Promise<unknown>;
}

/** The site-style Single's stored document as a record, or an empty one. */
function storedDocument(doc: unknown): Record<string, unknown> {
  return doc !== null && typeof doc === "object"
    ? (doc as Record<string, unknown>)
    : {};
}

/**
 * The site's shared styles as the compiler merges them: the code's, then the
 * stored ones over them by id.
 */
export function mergedSharedStyles(
  doc: unknown,
  defaults: SiteStyleData | undefined
): readonly unknown[] {
  // The section's one reading, which the Single's guards and its write under
  // the lock merge by too.
  return sharedStylesOverCode(defaults, storedDocument(doc).classes);
}

/** The site-style Single's document as the remove route reads it. */
function variableReadOf(
  doc: unknown,
  defaults: SiteStyleData | undefined
): VariableRead {
  const section = readStoredJson(storedDocument(doc).tokens);
  return {
    section:
      section !== null && typeof section === "object" && !Array.isArray(section)
        ? (section as Record<string, unknown>)
        : {},
    classes: mergedSharedStyles(doc, defaults),
    variablesWith: tokens => siteTokensOverCode(defaults, tokens),
    rev: documentVersionOf(doc),
  };
}

/**
 * The stored tokens section of the RESOLVED site-style Single, read and
 * written past its own permission: the route's declared permission admits
 * the caller. Written as the caller, marked as the route's write.
 */
export function siteStyleVariableStore(
  ctx: Pick<PluginRouteContext, "self" | "user">,
  nextly: VariableDirectApi,
  defaults: SiteStyleData | undefined
): VariableStore {
  const slug = ctx.self.singles[SITE_STYLE_SLUG] ?? SITE_STYLE_SLUG;
  return {
    read: async () =>
      variableReadOf(
        await nextly.findSingle({ slug, overrideAccess: true }),
        defaults
      ),
    // The update answers the document it stored, with its new version.
    write: async (section, from) =>
      variableReadOf(
        await nextly.updateSingle({
          slug,
          data: withVersionFrom({ tokens: section }, from.rev),
          overrideAccess: true,
          context: { ...VARIABLE_REMOVE_WRITE_CONTEXT },
          ...(ctx.user === null ? {} : { user: { id: ctx.user.id } }),
        }),
        defaults
      ),
  };
}

/** Refuse a caller who may not read Design, before any read. */
async function admitVariableReader(
  ctx: Pick<PluginRouteContext, "caller" | "self">
): Promise<void> {
  const style = ctx.self.singles[SITE_STYLE_SLUG] ?? SITE_STYLE_SLUG;
  // The routes are authenticated, so the dispatcher refuses an anonymous
  // caller first; `null` must still never read as allowed.
  const allowed = (await ctx.caller?.can("read", style)) ?? false;
  if (!allowed) {
    throw NextlyError.forbidden({
      logContext: { reason: "variable-usage-needs-site-style-read" },
    });
  }
}

/** What the routes are built from, per request. */
export interface VariableRouteSetup {
  /** The site's configured style: its code tier, looks included. */
  readonly defaults: SiteStyleData | undefined;
  /** The variable usage index for this request. */
  readonly usage: (ctx: PluginRouteContext) => SharedStyleUsageSource;
  /** The block types registered now. */
  readonly blocks: RegisteredBlocks;
  /** The removal's checks, as the installed plugin makes them for this caller. */
  readonly inUse: (
    ctx: PluginRouteContext,
    readNamed: ReadNamedDocuments
  ) => VariableRemovalChecks;
  /**
   * The pages the usage index does not cover, for this request; without
   * them, the uncounted read answers unchecked.
   */
  readonly uncovered?: (ctx: PluginRouteContext) => UncoveredPages;
}

/**
 * The variable routes. The reads (usage, the uncounted pages, where used)
 * are Design's read, asked in the handler before anything is read; the
 * removal and the clean-up declare Design's update. A
 * count of the site's pages is the shared-style count route, since one sweep
 * fills every usage index.
 */
export function variableRoutes(setup: VariableRouteSetup): {
  method: "GET" | "POST";
  checksAccess?: true;
  path: string;
  requiredPermission?: ReturnType<typeof siteStylePermission>;
  handler: (req: Request, ctx: PluginRouteContext) => Promise<Response>;
}[] {
  const siteStyleOf =
    (ctx: Pick<PluginRouteContext, "self">): SiteStyleNow =>
    async () => {
      const doc = await (
        await getCachedNextly()
      ).findSingle({
        slug: ctx.self.singles[SITE_STYLE_SLUG] ?? SITE_STYLE_SLUG,
        overrideAccess: true,
      });
      return {
        classes: mergedSharedStyles(doc, setup.defaults),
        variables: siteTokensOverCode(
          setup.defaults,
          storedDocument(doc).tokens
        ),
      };
    };
  return [
    {
      method: "GET",
      path: VARIABLE_USAGE_ROUTE_PATH,
      checksAccess: true, // The handler judges each caller.
      handler: async (req, ctx) => {
        await admitVariableReader(ctx);
        return respondDoc(
          await readVariableUsage(
            req,
            ctx,
            setup.usage(ctx),
            siteStyleOf(ctx),
            setup.blocks
          )
        );
      },
    },
    {
      method: "GET",
      path: VARIABLE_WHERE_USED_ROUTE_PATH,
      checksAccess: true, // The handler judges each caller.
      handler: async (req, ctx) => {
        await admitVariableReader(ctx);
        return readVariableUses(
          req,
          setup.usage(ctx),
          { named: namedDocumentsReader(ctx), single: namedSingleReader(ctx) },
          siteStyleOf(ctx),
          setup.blocks,
          ctx.self.singles[SITE_STYLE_SLUG] ?? SITE_STYLE_SLUG
        );
      },
    },
    {
      method: "POST",
      path: VARIABLE_REMOVE_ROUTE_PATH,
      requiredPermission: siteStylePermission("update"),
      handler: withDesignSystemRight(async (req, ctx) =>
        removeVariables(
          req,
          siteStyleVariableStore(ctx, await getCachedNextly(), setup.defaults),
          suppliedVariableIds(setup.defaults),
          setup.inUse(ctx, namedDocumentsReader(ctx))
        )
      ),
    },
    {
      method: "POST",
      path: VARIABLE_CLEAN_UP_ROUTE_PATH,
      requiredPermission: siteStylePermission("update"),
      handler: withDesignSystemRight(async (req, ctx) =>
        cleanUpVariables(
          req,
          cleanUpEach(
            siteStyleVariableStore(
              ctx,
              await getCachedNextly(),
              setup.defaults
            ),
            suppliedVariableIds(setup.defaults),
            setup.inUse(ctx, namedDocumentsReader(ctx)),
            (id, error) =>
              ctx.logger.warn(
                "[page-builder] a clean-up stopped at a variable it could not remove.",
                { variableId: id, error }
              )
          )
        )
      ),
    },
    {
      method: "GET",
      path: VARIABLE_UNCOUNTED_ROUTE_PATH,
      checksAccess: true, // The handler judges each caller.
      handler: async (req, ctx) => {
        await admitVariableReader(ctx);
        const ids = usageIds(req.url);
        const answer: VariablesUncountedResponse =
          setup.uncovered === undefined
            ? { checked: false }
            : await checkUncountedVariables(
                ids,
                setup.uncovered(ctx),
                (await siteStyleOf(ctx)()).variables
              );
        return respondDoc(answer);
      },
    },
  ];
}

/**
 * The clean-up's removals: of all its variables in one write, as the remove
 * route removes several, and of one variable alone, the remove route's own,
 * asked for that variable alone, so its refusal is its own and its write a
 * transaction of its own. Names are read once, from the stored section.
 */
export function cleanUpEach(
  store: VariableStore,
  supplied: ReadonlySet<string>,
  checks: Pick<VariableRemovalChecks, "inUse">,
  failed?: CleanUpEach["failed"]
): CleanUpEach {
  return {
    ...(failed === undefined ? {} : { failed }),
    names: async () =>
      new Map(
        [...storedVariables((await store.read()).section)].map(
          ([id, variable]) => [id, variable.name]
        )
      ),
    remove: id => removeStoredVariables([id], store, supplied, checks),
    // All of them in one write, judged together: the stored pages read once for the lot.
    removeAll: ids => removeStoredVariables(ids, store, supplied, checks),
  };
}

/**
 * The remove route's checks: the in-use check it makes before its write, and
 * the stored documents' own answer that check reads last, which the site
 * style's own write asks again under the composition graph lock
 * (`site-style-removal-lock`).
 */
export interface VariableRemovalChecks {
  readonly inUse: VariablesInUseCheck;
  readonly stillUsed: StillUsedVariables;
}

/** What the in-use check is bound to. */
export interface VariableCheckSetup {
  readonly usage: SharedStyleUsageSource;
  readonly blocks: RegisteredBlocks;
  readonly documents: () => Promise<StoredDocuments>;
  readonly limits: DocumentLimits;
  readonly firstReadable?: (
    uses: readonly StoredUse[]
  ) => Promise<string | undefined>;
  readonly pathOf: (id: string) => string;
  /** The pages the index does not cover (`uncovered-pages`). */
  readonly uncovered?: UncoveredPages;
}

/**
 * The in-use check, bound to the variable index, the registered block types
 * and the stored documents, with the rescan it ends on. The stored documents
 * are walked by `tokenUsageOf` under the page's bounds, the walk the index
 * records from.
 */
export function variableRemovalChecks(
  args: VariableCheckSetup
): VariableRemovalChecks {
  const stillUsed: StillUsedVariables = {
    // Asked by usage key (`variablesAsked`), each document read for the keys
    // the index records it under, so the two cannot disagree.
    uses: async (keys, signal) =>
      storedUsesOf(
        keys,
        stoppedByIfGiven(await args.documents(), signal),
        stored => usageKeysOf(tokenUsageOf(stored, args.limits))
      ),
    ...(args.firstReadable === undefined
      ? {}
      : { firstReadable: args.firstReadable }),
  };
  return {
    stillUsed,
    inUse: (removable, classes, variables) =>
      refuseVariablesInUse(
        removable,
        classes,
        variables,
        {
          usage: args.usage,
          blocks: args.blocks,
          stillUsed,
          ...(args.uncovered === undefined
            ? {}
            : { uncovered: args.uncovered }),
        },
        args.pathOf
      ),
  };
}

/**
 * The in-use check alone: what the site-style Single's guard makes for any
 * write that drops a variable other than the remove route's.
 */
export function variablesInUseCheck(
  args: VariableCheckSetup
): VariablesInUseCheck {
  return variableRemovalChecks(args).inUse;
}
