/**
 * Carrying the site's header & footer sets over to each page's own header and
 * footer choices, then retiring the sets.
 *
 * A page used to name one header & footer set; it now chooses its header and
 * its footer separately, and the site keeps a default for each. This moves an
 * existing site from the first to the second without any page drawing
 * something else, by the one rule the editor uses when an author moves a page
 * off its set by hand (`carry-over-rule`).
 *
 * ## The steps, each safe to stop after
 *
 * 1. The site's default header and footer, for each part the site has not
 *    chosen itself, set from its default set while it is published. This
 *    draws the same (a part the site chose wins over its default set), and
 *    gives the pages a default that no later choice of default set can move.
 *    The set routes stand down from the first pass on (`plugin-definition`).
 * 2. Every page, by id: each copy that names a set or has the old "No header
 *    or footer" switch on (its live row, and the working draft a published
 *    page holds) gets its two part choices, then the switch off, then no set.
 *    Each value is one field rewrite as the system, in its own transaction,
 *    from the version read (`STALE_VERSION` leaves the page for the next
 *    pass), and the order keeps every state in between drawing the same: a
 *    part the page chooses itself already wins over its set, and the set is
 *    cleared only once each part says what it drew.
 * 3. Once no page names a set: the default set cleared from the settings.
 * 4. Every set removed, through the fenced removal a seed's cleanup uses, so
 *    the sets' guards admit it and its record says the set was removed.
 * 5. The carry-over recorded as done, in the plugin's own options table.
 *
 * A pass that stops part way, by a refused write or by an error, leaves the
 * sets and the settings' default set in place until every page is through,
 * so every page draws as before; the start says so, and the next pass (the
 * next start or jobs sweep) carries on from what is stored. Nothing is kept
 * about how far a pass got: a page that no longer names a set is simply not
 * pending.
 *
 * ## Why not a SQL migration
 *
 * A plugin's migrations run before the app's own, which create the content
 * tables on a fresh database, and a host may rename the pages collection; a
 * fixed SQL statement against those tables would fail on the first and miss
 * the second. Removing the sets' declarations at the same time would also let
 * the app's next migration drop their table before any code could read it.
 * So the step runs as code once the site is serving, and the declarations stay
 * as storage no screen or API offers (`sets-retirement`).
 *
 * ## After it has run
 *
 * Each pass reads the record and asks whether anything names a set again: a
 * set's row or the settings' default set. An archive made before the upgrade
 * brings its sets and pages back through the plugin's rebuild, which sets the
 * record back to retiring (`archive/rebuild`). Either way the whole carry-over
 * runs again, by the same rule.
 *
 * @module default-layout/carry-over
 */
import {
  layoutRelationId,
  partComponentIds,
  PAGE_PARTS,
  regionsOf,
  sitePartDefaults,
  type LayoutRegion,
  type PartsSite,
  type PublishedSet,
  type SetParts,
} from "@nextlyhq/blocks-engine";
import {
  NextlyError,
  type FieldRewriteRequest,
  type FieldRewriteResult,
} from "@nextlyhq/plugin-sdk";
import { eq } from "@nextlyhq/plugin-sdk/db";
import {
  isUniqueViolation,
  type PluginDatabase,
} from "@nextlyhq/plugin-sdk/schema";

import { documentVersionOf } from "../document-version";
import { confirmedGone, unlessGone } from "../layout-removal/layout-references";
import type { LayoutRemovalStore } from "../layout-removal/store";
import { deleteUnrecordedLayout } from "../layout-removal/system-remove";
import { siteOptions } from "../schema/tables";
import { readSiteOption } from "../site-option-read";
import { isStaleVersion, retryOnStale } from "../stale-retry";

import type { CarryOverProblemStore } from "./carry-over-problem";
import { carriedPageParts, type CarriedParts } from "./carry-over-rule";
import {
  publishedComponentIds,
  storedPagePartsOf,
  type PartsSlugs,
} from "./effective-parts";
import { PAGE_PART_NONE_FIELDS, SITE_PART_FIELDS } from "./part-fields";
import {
  readLayoutSettings,
  relationId,
  writeLayoutSettings,
  type DefaultLayoutDirectApi,
  type LayoutSettings,
} from "./store";

/** The options-table row that records where the carry-over stands. */
export const SETS_CARRY_OVER_OPTION = "header-footer-sets";

/**
 * The record's value while the carry-over has started and not finished: the
 * default set's repair and seed stand down, since a set is no longer the
 * site's default.
 */
export const SETS_RETIRING = "retiring";

/** The record's value once done, followed by when. */
const SETS_CARRIED_PREFIX = "carried:";

/**
 * The context key on the carry-over's own reads and writes, which the sets'
 * retirement admits whatever it refuses others (`sets-retirement`).
 */
export const SETS_CARRY_OVER_CONTEXT_KEY = "pageBuilder.setsCarryOver";

/** Why each page changed, as its history keeps it. */
export const CARRY_OVER_REASON =
  "Headers and footers moved into components: this page now chooses its header and footer itself, drawing what it drew.";

/** How many pages one listing read asks for. */
const PAGE_SIZE = 100;

/** How many sets one listing read asks for. */
const SET_PAGE_SIZE = 100;

/** Whether a record's value says the carry-over is done. */
export function isCarriedRecord(value: string | null): boolean {
  return value !== null && value.startsWith(SETS_CARRIED_PREFIX);
}

/**
 * The record's value once done at `at`: what a finished carry-over writes,
 * and what a fresh site that never had a set starts with (`fresh-start`).
 */
export function carriedRecord(at: Date): string {
  return `${SETS_CARRIED_PREFIX}${at.toISOString()}`;
}

/** Where the carry-over's record is kept. */
export interface CarryOverMark {
  /** The record's value, or null where the carry-over never started. */
  read(): Promise<string | null>;
  /**
   * The same, read through a caller's transaction (the Drizzle executor core
   * hands a hook inside one), so the read never waits for a second
   * connection the open transaction may be holding. Read as `read` when
   * there is no transaction.
   */
  readOn(executor: unknown): Promise<string | null>;
  /** Set the record to `value`. */
  write(value: string): Promise<void>;
}

/** Which database, so a lost race to insert the row is recognised. */
type Dialect = Parameters<typeof isUniqueViolation>[0];

/** The record, as one row of the plugin's own options table. */
export function carryOverMark(
  db: Pick<PluginDatabase, "select" | "insert" | "update" | "table">,
  dialect: Dialect
): CarryOverMark {
  return {
    read: () => readSiteOption(db, SETS_CARRY_OVER_OPTION),
    readOn: async executor => {
      if (!isOptionReader(executor)) {
        return readSiteOption(db, SETS_CARRY_OVER_OPTION);
      }
      const table = db.table(siteOptions);
      const rows = await executor
        .select()
        .from(table)
        .where(eq(table.name, SETS_CARRY_OVER_OPTION))
        .limit(1);
      const value = (rows[0] as { value?: unknown } | undefined)?.value;
      return typeof value === "string" ? value : null;
    },
    write: async value => {
      try {
        await db.insert(siteOptions, { name: SETS_CARRY_OVER_OPTION, value });
      } catch (error) {
        if (!isUniqueViolation(dialect, error)) throw error;
        // The row is there already, from an earlier pass or another
        // process: set it to this value.
        await db
          .update(siteOptions, { value })
          .where(eq(db.table(siteOptions).name, SETS_CARRY_OVER_OPTION));
      }
    },
  };
}

/** A transaction's Drizzle executor, as far as reading one row needs. */
interface OptionReader {
  select(): {
    from(table: unknown): {
      where(condition: unknown): {
        limit(count: number): PromiseLike<unknown[]>;
      };
    };
  };
}

/** Whether a hook's executor answers the Drizzle calls a read makes. */
function isOptionReader(value: unknown): value is OptionReader {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { select?: unknown }).select === "function"
  );
}

/**
 * Whether this process has seen the carry-over done: what the sets'
 * retirement asks on every call it judges. Set by each pass; a process that
 * has not run one yet says no, and the sets stay offered until it has.
 */
export interface SetsRetirementState {
  carried: boolean;
}

/** What the carry-over adds to the upkeep's needs, from the installed plugin. */
export interface CarryOverParts {
  readonly mark: CarryOverMark;
  readonly retirement: SetsRetirementState;
  /** The RESOLVED collection components are stored in. */
  readonly components: string;
  readonly info: (message: string, meta?: Record<string, unknown>) => void;
  /** Where why the last pass stopped is kept, for the admin's notice. */
  readonly problem: CarryOverProblemStore;
}

/** The Direct API surface the carry-over uses. */
export type CarryOverDirectApi = Pick<
  DefaultLayoutDirectApi,
  "find" | "findByID" | "findSingle" | "updateSingle" | "delete"
>;

/** What the carry-over needs. */
export interface CarryOverDeps {
  readonly nextly: CarryOverDirectApi;
  readonly slugs: PartsSlugs;
  /** The RESOLVED pages slug. */
  readonly pagesSlug: string;
  /** The plugin's own field rewrite, made as the system. */
  readonly rewrite: (
    request: FieldRewriteRequest
  ) => Promise<FieldRewriteResult>;
  readonly mark: CarryOverMark;
  /** The Layout removals' fence, which a set's removal goes through. */
  readonly removals: LayoutRemovalStore;
  readonly retirement: SetsRetirementState;
  readonly warn: (message: string, meta?: Record<string, unknown>) => void;
  readonly info?: (message: string, meta?: Record<string, unknown>) => void;
  /** The clock the record is written by; the real one unless a test sets it. */
  readonly now?: () => Date;
}

/**
 * What one pass did. `carried-before`: done on an earlier pass and nothing
 * names a set since. `carried`: done on this pass, `pages` moved and `sets`
 * removed. `unfinished`: `waiting` pages or sets were left for the next pass
 * (saved while it ran, or being removed by someone else); the sets and the
 * settings stay until none is left. `fresh`: nothing named a set, so the site
 * started with its own header and footer and nothing was carried
 * (`fresh-start`).
 */
export type CarryOverOutcome =
  | { readonly kind: "fresh" }
  | { readonly kind: "carried-before" }
  | { readonly kind: "carried"; readonly pages: number; readonly sets: number }
  | {
      readonly kind: "unfinished";
      readonly pages: number;
      readonly waiting: number;
    };

/**
 * Whether this process holds every carry-over pass back: a seam for this
 * package's integration harness only (`__tests__/testing-after-start-seed`),
 * so its suites that test the sets' own code boot a site as it stood before
 * the upgrade. No option, setting or environment variable a site can reach
 * sets it; a site always carries its sets over.
 */
let heldByTestHarness = false;

/**
 * Hold (or release) every carry-over pass in this process. Called only by
 * this package's integration harness: see {@link heldByTestHarness}.
 */
export function holdSetsCarryOverForTestHarness(held: boolean): void {
  heldByTestHarness = held;
}

/** Whether the integration harness holds the carry-over back. */
export function setsCarryOverHeld(): boolean {
  return heldByTestHarness;
}

/** The pass in flight in this process, which a concurrent caller joins. */
let inFlight: Promise<CarryOverOutcome> | null = null;

/**
 * One pass of the carry-over, by the rule in the module docblock. The start
 * and the jobs sweep can begin one at once; the second joins the first.
 */
export function carryOverSets(deps: CarryOverDeps): Promise<CarryOverOutcome> {
  if (inFlight !== null) return inFlight;
  const run = carryOnce(deps).finally(() => {
    inFlight = null;
  });
  inFlight = run;
  return run;
}

/** The context every read and write of the carry-over carries. */
const OWN_CONTEXT = { [SETS_CARRY_OVER_CONTEXT_KEY]: true } as const;

/** One pass, unjoined. */
async function carryOnce(deps: CarryOverDeps): Promise<CarryOverOutcome> {
  const record = await deps.mark.read();
  if (isCarriedRecord(record) && !(await namesASetAgain(deps))) {
    deps.retirement.carried = true;
    return { kind: "carried-before" };
  }
  // From here the sets are offered again until the pass finishes: a set or a
  // page naming one is back, or the carry-over never finished.
  deps.retirement.carried = false;
  if (record !== SETS_RETIRING) await deps.mark.write(SETS_RETIRING);

  const sets = await publishedSets(deps);
  // The site's own default for each part first, from its default set: it
  // draws the same (a part the site chose wins over its default set), and the
  // pages are then compared with a default no later choice of default set can
  // move.
  if (!(await carrySiteDefaults(deps, sets, { clearDefaultSet: false }))) {
    return { kind: "unfinished", pages: 0, waiting: 1 };
  }
  const settings = await readLayoutSettings(deps.nextly, deps.slugs);
  const world: CarryWorld = {
    sets,
    site: await siteOf(deps, settings, sets),
  };

  const pages = await carryPages(deps, world);
  if (pages.waiting > 0) {
    return { kind: "unfinished", pages: pages.moved, waiting: pages.waiting };
  }
  // A page put on a set while the pages were walked is carried by the next
  // pass, while its set is still there to read.
  if (await anyPageNamesASet(deps)) {
    return { kind: "unfinished", pages: pages.moved, waiting: 1 };
  }
  if (!(await carrySiteDefaults(deps, sets, { clearDefaultSet: true }))) {
    return { kind: "unfinished", pages: pages.moved, waiting: 1 };
  }
  const removed = await removeSets(deps);
  if (removed.waiting > 0) {
    return { kind: "unfinished", pages: pages.moved, waiting: removed.waiting };
  }
  const now = deps.now ?? (() => new Date());
  await deps.mark.write(carriedRecord(now()));
  deps.retirement.carried = true;
  return { kind: "carried", pages: pages.moved, sets: removed.removed };
}

/**
 * Whether anything names a set after the carry-over was done: a set's row,
 * or the settings' default set. A page cannot name one again past the sets'
 * retirement, and an archive brings its pages back through the rebuild,
 * which starts the carry-over again; so no page is read here, on every pass.
 */
async function namesASetAgain(
  deps: Pick<CarryOverDeps, "nextly" | "slugs">
): Promise<boolean> {
  const anySet = await deps.nextly.find({
    collection: deps.slugs.layouts,
    status: "all",
    limit: 1,
    depth: 0,
    select: { id: true },
    overrideAccess: true,
    context: { ...OWN_CONTEXT },
  });
  if (anySet.items.length > 0) return true;
  const { defaultLayout } = await readLayoutSettings(deps.nextly, deps.slugs);
  return defaultLayout !== null;
}

/**
 * Whether anything names a set at all: a set's row, the settings' default
 * set, or a page's live row. Nothing does on a site that never had the sets,
 * which starts with its own header and footer instead (`fresh-start`).
 */
export async function namesAnySet(
  deps: Pick<CarryOverDeps, "nextly" | "slugs" | "pagesSlug">
): Promise<boolean> {
  return (await namesASetAgain(deps)) || (await anyPageNamesASet(deps));
}

/** Whether a page's live row names a set or has the switch on. */
async function anyPageNamesASet(
  deps: Pick<CarryOverDeps, "nextly" | "pagesSlug">
): Promise<boolean> {
  const found = await deps.nextly.find({
    collection: deps.pagesSlug,
    where: {
      or: [{ layout: { exists: true } }, { noHeaderFooter: { equals: true } }],
    },
    status: "all",
    limit: 1,
    depth: 0,
    select: { id: true },
    overrideAccess: true,
    context: { ...OWN_CONTEXT },
  });
  return found.items.length > 0;
}

/** Every set published now, by id, with the regions it fills. */
async function publishedSets(
  deps: Pick<CarryOverDeps, "nextly" | "slugs">
): Promise<ReadonlyMap<string, readonly LayoutRegion[]>> {
  const found = new Map<string, readonly LayoutRegion[]>();
  await walkById(
    where =>
      deps.nextly.find({
        collection: deps.slugs.layouts,
        ...(where === undefined ? {} : { where }),
        status: "published",
        sort: "id",
        limit: SET_PAGE_SIZE,
        depth: 0,
        select: { id: true, areas: true },
        overrideAccess: true,
        context: { ...OWN_CONTEXT },
      }),
    row => {
      const id = relationId(row);
      if (id !== null) found.set(id, regionsOf(row as { areas?: unknown }));
    }
  );
  return found;
}

/**
 * What a page write naming set `setId` keeps for each part, by the shared
 * rule, once the carry-over has started: so a write made while it runs, or
 * after, stores the part choices the set would have drawn rather than a set
 * the carry-over may already have walked past. A set that is not published,
 * or gone, gives the site default for both parts.
 */
export async function carriedPartsForSet(
  deps: Pick<CarryOverDeps, "nextly" | "slugs">,
  setId: string
): Promise<CarriedParts> {
  const sets = await publishedSets(deps);
  const settings = await readLayoutSettings(deps.nextly, deps.slugs);
  const site = await siteOf(deps, settings, sets);
  const regions = sets.get(setId);
  return carriedPageParts(
    {},
    regions === undefined ? null : { set: { id: setId, regions } },
    site
  );
}

/** What every page is carried over against, read once per pass. */
interface CarryWorld {
  /** Every set published now, with the regions it fills. */
  readonly sets: ReadonlyMap<string, readonly LayoutRegion[]>;
  readonly site: PartsSite;
}

/**
 * The site as the rule asks about it: its default for each part (its own
 * choice, else its default set's part while that set is published), and
 * which components its own choices name are published.
 */
async function siteOf(
  deps: Pick<CarryOverDeps, "nextly" | "slugs">,
  settings: LayoutSettings,
  sets: ReadonlyMap<string, readonly LayoutRegion[]>
): Promise<PartsSite> {
  const defaults = sitePartDefaults(
    settings.parts,
    defaultSetOf(settings, sets)
  );
  const published = await publishedComponentIds(
    deps.nextly,
    deps.slugs.components,
    partComponentIds(
      { header: { kind: "default" }, footer: { kind: "default" } },
      defaults
    )
  );
  return { defaults, isPublished: id => published.has(id) };
}

/** The settings' default set while it is published, or null. */
function defaultSetOf(
  settings: LayoutSettings,
  sets: ReadonlyMap<string, readonly LayoutRegion[]>
): PublishedSet | null {
  const id = settings.defaultLayout;
  if (id === null) return null;
  const regions = sets.get(id);
  return regions === undefined ? null : { id, regions };
}

/** The page fields a copy is read with. */
const PAGE_FIELDS = {
  id: true,
  status: true,
  layout: true,
  noHeaderFooter: true,
  header: true,
  [PAGE_PART_NONE_FIELDS.header]: true,
  footer: true,
  [PAGE_PART_NONE_FIELDS.footer]: true,
} as const;

/** One copy of a page as read. */
type PageCopy = Readonly<Record<string, unknown>>;

/** Whether a copy names a set or has the switch on. */
function namesSetOrSwitch(copy: PageCopy | null | undefined): boolean {
  if (copy === null || copy === undefined) return false;
  // Any stored value, a blank one included: it is what the listing's
  // `exists` finds, so a page holding one is moved, not found again forever.
  const layout = copy.layout;
  return (
    (layout !== null && layout !== undefined) || copy.noHeaderFooter === true
  );
}

/** Every page walked, each pending copy moved off its set. */
async function carryPages(
  deps: CarryOverDeps,
  world: CarryWorld
): Promise<{ moved: number; waiting: number }> {
  let moved = 0;
  let waiting = 0;
  const pending: string[] = [];
  await walkById(
    where =>
      deps.nextly.find({
        collection: deps.pagesSlug,
        ...(where === undefined ? {} : { where }),
        status: "all",
        sort: "id",
        limit: PAGE_SIZE,
        depth: 0,
        select: { id: true, status: true, layout: true, noHeaderFooter: true },
        overrideAccess: true,
        context: { ...OWN_CONTEXT },
      }),
    row => {
      const id = relationId(row);
      if (id === null) return;
      const copy = row as PageCopy;
      // A published page may hold a working draft naming a set while its
      // live row names none, so every published page is read again below.
      if (namesSetOrSwitch(copy) || copy.status === "published") {
        pending.push(id);
      }
    }
  );
  for (const id of pending) {
    const outcome = await carryPage(deps, id, world);
    if (outcome === "moved") moved += 1;
    if (outcome === "waiting") waiting += 1;
  }
  if (moved > 0) {
    deps.info?.(
      `[page-builder] carried ${moved} ${moved === 1 ? "page" : "pages"} over from header & footer sets to their own header and footer`,
      { moved }
    );
  }
  return { moved, waiting };
}

/** What a copy stores once carried over. */
type CarriedCopy = CarriedParts & {
  readonly layout: null;
  readonly noHeaderFooter: false;
};

/** The fields a page is rewritten in, in the order every state draws the same. */
const REWRITE_ORDER = [
  "header",
  PAGE_PART_NONE_FIELDS.header,
  "footer",
  PAGE_PART_NONE_FIELDS.footer,
  "noHeaderFooter",
  "layout",
] as const satisfies readonly (keyof CarriedCopy)[];

/** What a pending copy stores once carried, by the shared rule. */
function carriedCopy(copy: PageCopy, world: CarryWorld): CarriedCopy {
  const setId = layoutRelationId(copy.layout);
  const regions = setId === null ? undefined : world.sets.get(setId);
  // A set that is not published, or gone, draws the site default today, as
  // naming none does.
  const set: SetParts | null =
    copy.noHeaderFooter === true
      ? { switchedOff: true }
      : setId !== null && regions !== undefined
        ? { set: { id: setId, regions } }
        : null;
  return {
    ...carriedPageParts(storedPagePartsOf(copy), set, world.site),
    layout: null,
    noHeaderFooter: false,
  };
}

/** A stored value as the rewrite compares it: a relationship as its id. */
function storedValue(field: keyof CarriedCopy, copy: PageCopy): unknown {
  const value = copy[field];
  // The set as stored, so a blank one counts as something to clear.
  if (field === "layout") return value ?? null;
  if (field === "header" || field === "footer") {
    return layoutRelationId(value);
  }
  return value === true;
}

/** A page's two copies as read, and the version they were read at. */
interface PageCopies {
  readonly version: string;
  readonly live: PageCopy;
  /** The working draft a published page holds, or null where it holds none. */
  readonly draft: PageCopy | null;
}

/**
 * Page `id`'s live row and working draft, read as the system: null for a page
 * deleted since it was listed, `waiting` for one still there and unreadable
 * for now.
 */
async function readCopies(
  deps: CarryOverDeps,
  id: string
): Promise<PageCopies | null | "waiting"> {
  let latest: unknown;
  try {
    // The working draft where the page holds one, else its row; a
    // not-found answer counts as gone only once a listing confirms it.
    latest = await unlessGone(
      deps.nextly.findByID({
        collection: deps.pagesSlug,
        id,
        draft: true,
        depth: 0,
        overrideAccess: true,
        context: { ...OWN_CONTEXT },
      }),
      () => confirmedGone(deps.nextly, deps.pagesSlug, id)
    );
  } catch (error) {
    if (NextlyError.isCode(error, "NOT_FOUND")) return "waiting";
    throw error;
  }
  if (latest === null) return null;
  const version = documentVersionOf(latest);
  if (version === undefined) return "waiting";
  const liveRows = await deps.nextly.find({
    collection: deps.pagesSlug,
    where: { id: { equals: id } },
    status: "all",
    limit: 1,
    depth: 0,
    select: PAGE_FIELDS,
    overrideAccess: true,
    context: { ...OWN_CONTEXT },
  });
  const live = liveRows.items[0] as PageCopy | undefined;
  if (live === undefined) return null;
  const draft = latest as PageCopy;
  return {
    version,
    live,
    draft: draft._isWorkingDraft === true ? draft : null,
  };
}

/** What each copy stores once carried, or null for a copy naming no set. */
interface CopyTargets {
  readonly live: CarriedCopy | null;
  readonly draft: CarriedCopy | null;
}

/** The targets for a page's copies, by the shared rule. */
function targetsOf(
  copies: Pick<PageCopies, "live" | "draft">,
  world: CarryWorld
): CopyTargets {
  return {
    live: namesSetOrSwitch(copies.live)
      ? carriedCopy(copies.live, world)
      : null,
    draft: namesSetOrSwitch(copies.draft)
      ? carriedCopy(copies.draft as PageCopy, world)
      : null,
  };
}

/** Whether rewriting `field` changes either copy. */
function fieldChanges(
  field: keyof CarriedCopy,
  copies: Pick<PageCopies, "live" | "draft">,
  targets: CopyTargets
): boolean {
  const differs = (copy: PageCopy | null, target: CarriedCopy | null) =>
    copy !== null &&
    target !== null &&
    storedValue(field, copy) !== target[field];
  return (
    differs(copies.live, targets.live) || differs(copies.draft, targets.draft)
  );
}

/**
 * The value one copy of `field` takes: its target where the copy is moved,
 * else what it holds. A language's own draft holds none of these fields.
 */
function rewrittenValue(
  field: keyof CarriedCopy,
  targets: CopyTargets,
  current: unknown,
  copy: { readonly form: "live" | "draft"; readonly locale: string | null }
): unknown {
  const target =
    copy.locale !== null
      ? null
      : copy.form === "live"
        ? targets.live
        : targets.draft;
  return target === null ? (current ?? null) : target[field];
}

/**
 * Move page `id` off its set, on each copy that names one: `moved`,
 * `unchanged` (nothing named a set, or the page is gone), or `waiting` (saved
 * since it was read, or unreadable for now; the next pass reads it again).
 */
async function carryPage(
  deps: CarryOverDeps,
  id: string,
  world: CarryWorld
): Promise<"moved" | "unchanged" | "waiting"> {
  const copies = await readCopies(deps, id);
  if (copies === null) return "unchanged";
  if (copies === "waiting") return "waiting";
  const targets = targetsOf(copies, world);
  if (targets.live === null && targets.draft === null) return "unchanged";
  let version = copies.version;
  try {
    for (const field of REWRITE_ORDER) {
      if (!fieldChanges(field, copies, targets)) continue;
      const done = await deps.rewrite({
        collection: deps.pagesSlug,
        id,
        field,
        expectedVersion: version,
        set: {
          from: (current, copy) =>
            rewrittenValue(field, targets, current, copy),
        },
        reason: CARRY_OVER_REASON,
      });
      version = done.version;
    }
  } catch (error) {
    if (NextlyError.isCode(error, "STALE_VERSION")) return "waiting";
    throw error;
  }
  return "moved";
}

/**
 * The site's default header and footer, for each part the site has not
 * chosen itself, set from its default set while that set is published; and,
 * with `clearDefaultSet`, the default set cleared. One write, from the
 * settings as read: a change made meanwhile refuses it, and it is judged
 * again on what is stored then. False when the settings kept changing under
 * it, which the next pass decides again.
 */
async function carrySiteDefaults(
  deps: CarryOverDeps,
  sets: ReadonlyMap<string, readonly LayoutRegion[]>,
  options: { readonly clearDefaultSet: boolean }
): Promise<boolean> {
  try {
    await retryOnStale(
      () => readLayoutSettings(deps.nextly, deps.slugs),
      async settings => {
        const own = sitePartDefaults(settings.parts, null);
        const fromSet = sitePartDefaults(
          settings.parts,
          defaultSetOf(settings, sets)
        );
        const data: Record<string, string | boolean | null> = {};
        for (const part of PAGE_PARTS) {
          const chosen = fromSet[part];
          if (own[part] !== null || chosen === null) continue;
          const fields = SITE_PART_FIELDS[part];
          data[fields.component] =
            chosen.kind === "component" ? chosen.id : null;
          data[fields.none] = chosen.kind === "none";
        }
        const clears =
          options.clearDefaultSet && settings.defaultLayout !== null;
        if (Object.keys(data).length === 0 && !clears) return;
        await writeLayoutSettings(deps.nextly, deps.slugs, settings, {
          ...data,
          ...(clears ? { defaultLayout: null } : {}),
        });
      }
    );
  } catch (error) {
    if (isStaleVersion(error)) return false;
    throw error;
  }
  return true;
}

/** Every set removed, each through the fenced removal. */
async function removeSets(
  deps: CarryOverDeps
): Promise<{ removed: number; waiting: number }> {
  const ids: string[] = [];
  await walkById(
    where =>
      deps.nextly.find({
        collection: deps.slugs.layouts,
        ...(where === undefined ? {} : { where }),
        status: "all",
        sort: "id",
        limit: SET_PAGE_SIZE,
        depth: 0,
        select: { id: true },
        overrideAccess: true,
        context: { ...OWN_CONTEXT },
      }),
    row => {
      const id = relationId(row);
      if (id !== null) ids.push(id);
    }
  );
  let removed = 0;
  let waiting = 0;
  for (const id of ids) {
    try {
      await deleteUnrecordedLayout(
        {
          nextly: deps.nextly,
          store: deps.removals,
          layouts: deps.slugs.layouts,
        },
        id
      );
      removed += 1;
    } catch (error) {
      // Someone's own removal of the set is under way: it finishes it, and
      // the next pass finds the set gone.
      if (NextlyError.isCode(error, "CONFLICT")) {
        waiting += 1;
        continue;
      }
      throw error;
    }
  }
  return { removed, waiting };
}

/** A listing's filter, as the Direct API takes it. */
type ListWhere = NonNullable<
  Parameters<CarryOverDirectApi["find"]>[0]["where"]
>;

/** A listing read by an id cursor, so a row deleted meanwhile shifts none. */
async function walkById(
  read: (
    where: ListWhere | undefined
  ) => Promise<{ items: unknown[]; meta?: { hasNext?: boolean } }>,
  each: (row: unknown) => void
): Promise<void> {
  let after: string | null = null;
  for (;;) {
    const page = await read(
      after === null ? undefined : { id: { greater_than: after } }
    );
    for (const row of page.items) {
      each(row);
      const id = relationId(row);
      if (id !== null) after = id;
    }
    if (page.meta?.hasNext !== true || page.items.length === 0) return;
  }
}
