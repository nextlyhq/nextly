/**
 * Publishing and discarding the design changes waiting in the Site Style
 * Single (`site-style-drafts`): the two routes behind "Publish design
 * changes".
 *
 * Both are Design's own actions, so both need Design's update
 * (`update-site-style`), declared on the route and judged by the dispatcher
 * before anything is read. Both write the Single as the caller, past its own
 * read permission, with the mark that lets only them set what waits.
 *
 * ## What the author was shown is what is published
 *
 * A publish names each change by the mark the author's list showed: its
 * value's key, and when and by whom it was last changed, which every change
 * of a waiting value moves. Each is judged against the Single as it is now,
 * value by value, and the request stays small whatever the values hold. Where someone has since published that value
 * differently, or changed the waiting value, the publish is refused, naming
 * the value and who changed it, rather than putting live something the author
 * never saw or overwriting what someone else put live. A change that went
 * live exactly as listed is no conflict. Nothing is published from a refused
 * request: a publish is one write.
 *
 * A change made after the list was opened, of a value it does not name, is
 * left waiting: it was not shown.
 *
 * A discard names each change by its mark too, and is refused the same way where someone has changed that value since. Both
 * record who settled each value, which a later refusal names.
 *
 * @module site-style-changes-route
 */
import { tokenIdentity, type SiteTokenSet } from "@nextlyhq/blocks-engine";
import {
  NextlyError,
  respondMutation,
  type PluginRoutePermissionScope,
} from "@nextlyhq/plugin-sdk";
import { z } from "nextly/zod";

import { withVersionFrom } from "./document-version";
import { withDesignSystemRight } from "./fields/role-rights";
import { SHARED_STYLE_IN_USE_CODE } from "./library-contract";
import { refuseStoredUses, type StillUsed } from "./shared-style-rescan";
import {
  invalidRequest,
  jsonBody,
  type SharedStyleDirectApi,
} from "./shared-styles-routes";
import type { SiteStyleData } from "./site-style";
import {
  DESIGN_CHANGES_DISCARD_ROUTE_PATH,
  DESIGN_CHANGES_FIELD,
  DESIGN_CHANGES_MAX,
  DESIGN_CHANGES_PUBLISH_ROUTE_PATH,
  designChangeConflicts,
  designValueName,
  designValues,
  designChangeList,
  designChangeMark,
  type DesignChangeMark,
  type DesignChangesDiscardRequest,
  type DesignChangesPublishRequest,
  discardedChanges,
  publishedChanges,
  publishedSections,
  stillWaiting,
  type DesignChangeConflict,
  type DesignSections,
  type StoredDesignChanges,
} from "./site-style-drafts";
import {
  checkStoredClasses,
  checkStoredFonts,
  checkStoredTokens,
  configuredClassesOver,
} from "./site-style-record";
import {
  DESIGN_CHANGES_WRITE_CONTEXT,
  droppedSharedStyles,
  type NamedVariable,
  type VariablesInUseCheck,
  readStoredSiteStyleVersioned,
  sharedStylesOverCode,
  storedVariables,
  refuseDroppedSiteTextUses,
  SITE_STYLE_SLUG,
  siteTokensOverCode,
  undefinedSharedStyleVariables,
  undefinedSharedStyleVariablesRefusal,
} from "./site-style-storage";
import { textStyleReasons } from "./site-text-uses";
import { retryOnStale } from "./stale-retry";
import { readStoredJson, sameStoredValue } from "./stored-json";
import { variablesAsked } from "./token-usage";
import { sharedStyleReasons, variableReasons } from "./variables-routes";

/** The longest design value key a request may name. */
const DESIGN_VALUE_KEY_MAX = 8192;

/** One listed change, by the mark the list showed (`DesignChangeMark`). */
const Mark = z.strictObject({
  key: z.string().min(3).max(DESIGN_VALUE_KEY_MAX),
  before: z.string().min(1).max(64),
  after: z.string().min(1).max(64),
});

/**
 * A publish or a discard: the changes the author's list showed, each key
 * once. A publish may instead say `all`: every change waiting, as it stands
 * when the request is judged, for a client that shows no list (a script, a
 * test); the live design it leaves is judged the same.
 */
const ListedBody = z.union([
  z.strictObject({
    changes: z
      .array(Mark)
      .min(1)
      .max(DESIGN_CHANGES_MAX)
      .refine(
        changes =>
          new Set(changes.map(change => change.key)).size === changes.length,
        { message: "Each design change is named once." }
      ),
  }),
  z.strictObject({ all: z.literal(true) }),
]);

/** The changes a request names, `"all"`, or the refusal of a malformed one. */
async function listedOf(req: Request): Promise<DesignChangeMark[] | "all"> {
  const parsed = ListedBody.safeParse(await jsonBody(req));
  if (!parsed.success) {
    throw invalidRequest(
      `Name between 1 and ${DESIGN_CHANGES_MAX} design changes, each once, by its key and the digests of its two values.`
    );
  }
  if ("all" in parsed.data) return "all";
  return parsed.data.changes.map(change => ({ ...change }));
}

/** The Single as one read gave it: its design sections, what waits, its version. */
export interface DesignChangesRead {
  readonly sections: DesignSections;
  readonly changes: StoredDesignChanges;
  readonly rev: string | undefined;
}

/** How the routes read and write the Single. */
export interface DesignChangesStore {
  read(): Promise<DesignChangesRead>;
  /** Write `data` made from `from`, refused where the Single moved on since. */
  write(data: Record<string, unknown>, from: DesignChangesRead): Promise<void>;
}

/** Accounts' names by id; an id naming no account is left out. */
export type AccountNames = (
  ids: readonly string[]
) => Promise<ReadonlyMap<string, string>>;

/** What the routes are handed. */
export interface DesignChangesSetup {
  readonly store: DesignChangesStore;
  /** Who is acting, where a person is. */
  readonly by: string | undefined;
  readonly names: AccountNames;
  /** The site's code tier, which a published design must still resolve over. */
  readonly defaults: SiteStyleData | undefined;
  /**
   * What still uses a variable or a shared style in the stored documents
   * (pages, components, Singles), as the remove routes ask it: a publish
   * taking one away from the live site is refused while one is used.
   * Absent, nothing stored is asked about.
   */
  readonly inUse?: {
    readonly variables: () => VariablesInUseCheck | undefined;
    readonly styles: () => StillUsed;
  };
  readonly now?: () => Date;
}

/** The words joining names: "A", "A and B", "A, B and C". */
function joined(words: readonly string[]): string {
  if (words.length <= 1) return words[0] ?? "";
  return `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
}

/**
 * The refusal of a request over the values someone changed since the list
 * was opened, naming each value and who changed it.
 */
async function changedSinceRefusal(
  conflicts: readonly DesignChangeConflict[],
  read: DesignChangesRead,
  names: AccountNames,
  verb: "published" | "discarded"
): Promise<NextlyError> {
  const now = designValues(read.sections);
  let known: ReadonlyMap<string, string> = new Map();
  try {
    known = await names([
      ...new Set(conflicts.flatMap(conflict => conflict.by ?? [])),
    ]);
  } catch {
    // A name that cannot be read is said as "someone else", never as a 500
    // in place of the refusal.
  }
  const byWho = new Map<string, string[]>();
  for (const conflict of conflicts) {
    const pending = read.changes.pending[conflict.key];
    const value = designValueName(conflict.key, [
      now.get(conflict.key),
      pending?.before,
    ]);
    const who =
      (conflict.by === undefined ? undefined : known.get(conflict.by)) ??
      "someone else";
    byWho.set(who, [...(byWho.get(who) ?? []), value]);
  }
  const clauses = [...byWho].map(
    ([who, values]) =>
      `${joined(values)} ${values.length === 1 ? "was" : "were"} changed by ${who}`
  );
  return NextlyError.conflict({
    reason: "state",
    message: `${joined(clauses)} after you opened this list, so nothing was ${verb}. Open the list again to see the change.`,
    logContext: { keys: conflicts.map(conflict => conflict.key) },
  });
}

/**
 * Refuse a publish that would leave the live design naming what it does not
 * define: a variable or text style the live site had, or one still waiting,
 * that the publish leaves out of the live design while a live shared style,
 * Default text row or variable still names it. A removal published without
 * the change that stops using what it removes is refused, and so is a change
 * published without the new variable or style it uses. Judged between the
 * two live designs and the one being edited, so what was unresolved before
 * this publish is never refused for it.
 */
function refuseNewlyUnresolved(
  defaults: SiteStyleData | undefined,
  sections: {
    now: DesignSections;
    next: DesignSections;
    edited: DesignSections;
  }
): void {
  const { now: liveNow, next: liveNext, edited } = sections;
  refuseNewSectionIssues(defaults, liveNow, liveNext);
  const unresolved = (live: DesignSections) =>
    undefinedSharedStyleVariables(defaults, {
      classes: live.classes,
      held: [],
      tokens: live.tokens,
    });
  const before = new Set(unresolved(liveNow));
  const added = unresolved(liveNext).filter(id => !before.has(id));
  if (added.length > 0) throw undefinedSharedStyleVariablesRefusal(added);
  const variables = siteTokensOverCode(defaults, liveNext.tokens);
  const missing = missingVariables(variables, [liveNow, edited]);
  refuseDroppedSiteTextUses(missing, variables);
  refuseNamedVariablesDropped(defaults, missing, variables, liveNext);
  refuseFollowedStylesDropped(defaults, [liveNow, edited], liveNext);
}

/**
 * Refuse a publish whose live sections the Single would not store: each
 * section judged by the Single's own checks, as a write of it is, and only
 * what this publish brings in (two live styles left with one name by one
 * rename published without the other, say), never an issue the live design
 * already had.
 */
function refuseNewSectionIssues(
  defaults: SiteStyleData | undefined,
  liveNow: DesignSections,
  liveNext: DesignSections
): void {
  const policy = { defaults };
  const checks = {
    tokens: (raw: unknown) => checkStoredTokens(readStoredJson(raw), policy),
    fonts: (raw: unknown) => checkStoredFonts(readStoredJson(raw)),
    classes: (raw: unknown) => checkStoredClasses(readStoredJson(raw), policy),
  } as const;
  const errors = (["tokens", "fonts", "classes"] as const).flatMap(section => {
    const before = new Set(checks[section](liveNow[section]).issues);
    return checks[section](liveNext[section])
      .issues.filter(issue => !before.has(issue))
      .map(message => ({ path: section, code: "INVALID_VALUE", message }));
  });
  if (errors.length === 0) return;
  throw NextlyError.validation({
    errors,
    logContext: { reason: "design-publish-leaves-invalid-section" },
  });
}

/**
 * The variables the live site had, or that wait, which the live design a
 * publish leaves does not define, by identity, each with its name.
 */
function missingVariables(
  live: SiteTokenSet,
  from: readonly DesignSections[]
): NamedVariable[] {
  const defined = new Set(live.tokens.map(tokenIdentity));
  const missing = new Map<string, NamedVariable>();
  for (const sections of from) {
    for (const variable of storedVariables(sections.tokens).values()) {
      if (!defined.has(variable.id) && !missing.has(variable.id)) {
        missing.set(variable.id, variable);
      }
    }
  }
  return [...missing.values()];
}

/**
 * Refuse a publish that takes away a variable a live variable or shared style
 * still names through `var()`, as a shadow names its colour: the same reasons
 * a removal of the variable gives.
 */
function refuseNamedVariablesDropped(
  defaults: SiteStyleData | undefined,
  dropped: readonly NamedVariable[],
  variables: SiteTokenSet,
  liveNext: DesignSections
): void {
  if (dropped.length === 0) return;
  const asked = variablesAsked(
    dropped.map(variable => variable.id),
    variables.prefix
  );
  const reasons = [
    ...sharedStyleReasons(
      dropped,
      sharedStylesOverCode(defaults, liveNext.classes),
      asked
    ),
    ...variableReasons(dropped, variables, asked),
  ];
  if (reasons.length === 0) return;
  throw NextlyError.validation({
    errors: reasons.map(reason => ({
      path: "tokens",
      code: SHARED_STYLE_IN_USE_CODE,
      message: reason.message,
    })),
    logContext: { variableIds: dropped.map(variable => variable.id) },
  });
}

/**
 * Refuse a publish that takes away a text style a live Default text row
 * still follows: the row would fall back to its own values on every page.
 * The same words the shared-style removal gives, naming each row.
 */
function refuseFollowedStylesDropped(
  defaults: SiteStyleData | undefined,
  from: readonly DesignSections[],
  liveNext: DesignSections
): void {
  const supplied = new Set(
    configuredClassesOver(defaults, liveNext.tokens).map(entry => entry.id)
  );
  const missing = new Map<string, string>();
  for (const sections of from) {
    const named = designValues(sections);
    for (const id of droppedSharedStyles(
      sections.classes,
      liveNext.classes,
      supplied
    )) {
      if (!missing.has(id)) {
        missing.set(
          id,
          designValueName(`style:${id}`, [named.get(`style:${id}`)])
        );
      }
    }
  }
  if (missing.size === 0) return;
  const reasons = textStyleReasons(
    [...missing].map(([id, name]) => ({ id, name })),
    siteTokensOverCode(defaults, liveNext.tokens)
  );
  if (reasons.length === 0) return;
  throw NextlyError.validation({
    errors: reasons.map(reason => ({
      path: "classes",
      code: SHARED_STYLE_IN_USE_CODE,
      message: reason.message,
    })),
    logContext: { classIds: [...missing.keys()] },
  });
}

/**
 * Refuse a publish that takes away from the live site a variable or a shared
 * style a stored document still uses, with the remove routes' own checks and
 * words: a page saved while the removal waited, or one using it all along,
 * would otherwise draw a reference the live design no longer defines.
 */
async function refuseStoredUsesTakenAway(
  setup: DesignChangesSetup,
  liveNow: DesignSections,
  liveNext: DesignSections
): Promise<void> {
  if (setup.inUse === undefined) return;
  const variables = siteTokensOverCode(setup.defaults, liveNext.tokens);
  const takenVariables = missingVariables(variables, [liveNow]);
  const check = setup.inUse.variables();
  if (takenVariables.length > 0 && check !== undefined) {
    await check(
      takenVariables,
      sharedStylesOverCode(setup.defaults, liveNext.classes),
      variables
    );
  }
  const supplied = new Set(
    configuredClassesOver(setup.defaults, liveNext.tokens).map(
      entry => entry.id
    )
  );
  const takenStyles = droppedSharedStyles(
    liveNow.classes,
    liveNext.classes,
    supplied
  );
  if (takenStyles.length > 0) {
    await refuseStoredUses(takenStyles, setup.inUse.styles(), "classIds");
  }
}

/** Every change waiting in `read`, by its mark now. */
function everyWaiting(read: DesignChangesRead): DesignChangeMark[] {
  return designChangeList(read.sections, read.changes).map(designChangeMark);
}

/** What a request that splits a waiting fluid text range is told. */
const FLUID_RANGE_TOGETHER =
  "The fluid text range is waiting to be published, and it remade the text sizes that grow with it. While it waits, design changes are published or discarded together: use Publish or Discard all.";

/**
 * Refuse a request that settles a waiting fluid text range apart from the
 * other waiting changes, or them apart from it: the range remade every size
 * that grows with the screen, in the variables, Default text and shared
 * styles, so the live site must take or leave them as one, or it draws sizes
 * made for one range across another.
 */
function refuseSplitFluidRange(
  changes: StoredDesignChanges,
  listed: readonly DesignChangeMark[]
): void {
  if (!("tokens:fluidRange" in changes.pending)) return;
  const named = new Set(listed.map(change => change.key));
  if (Object.keys(changes.pending).every(key => named.has(key))) return;
  throw NextlyError.conflict({
    reason: "state",
    message: FLUID_RANGE_TOGETHER,
    logContext: { reason: "fluid-range-settled-apart" },
  });
}

/** Publish the listed changes, judged value by value against the Single now. */
export async function publishDesignChanges(
  req: Request,
  setup: DesignChangesSetup
): Promise<Response> {
  const asked = await listedOf(req);
  return retryOnStale(
    () => setup.store.read(),
    async read => {
      const listed: DesignChangesPublishRequest["changes"] =
        asked === "all" ? everyWaiting(read) : asked;
      refuseSplitFluidRange(read.changes, listed);
      const conflicts = designChangeConflicts(
        read.sections,
        read.changes,
        listed,
        "publish"
      );
      if (conflicts.length > 0) {
        throw await changedSinceRefusal(
          conflicts,
          read,
          setup.names,
          "published"
        );
      }
      const keys = stillWaiting(
        read.changes,
        listed.map(change => change.key)
      );
      if (keys.length === 0) {
        return respondMutation("These design changes are already published.", {
          published: [],
        });
      }
      const next = publishedChanges(read.changes, keys, read.sections, {
        ...(setup.by === undefined ? {} : { by: setup.by }),
        at: (setup.now ?? (() => new Date()))().toISOString(),
      });
      // The design as it would go live must still resolve, and nothing a
      // stored document uses may be taken away from it.
      const liveNow = publishedSections(read.sections, read.changes);
      const liveNext = publishedSections(read.sections, next);
      refuseNewlyUnresolved(setup.defaults, {
        now: liveNow,
        next: liveNext,
        edited: read.sections,
      });
      await refuseStoredUsesTakenAway(setup, liveNow, liveNext);
      await setup.store.write({ [DESIGN_CHANGES_FIELD]: next }, read);
      return respondMutation(
        keys.length === 1
          ? "1 design change published."
          : `${keys.length} design changes published.`,
        { published: keys }
      );
    }
  );
}

/** Discard the listed changes, each back to the value the live site uses. */
export async function discardDesignChanges(
  req: Request,
  setup: DesignChangesSetup
): Promise<Response> {
  const asked = await listedOf(req);
  return retryOnStale(
    () => setup.store.read(),
    async read => {
      const listed: DesignChangesDiscardRequest["changes"] =
        asked === "all" ? everyWaiting(read) : asked;
      refuseSplitFluidRange(read.changes, listed);
      const conflicts = designChangeConflicts(
        read.sections,
        read.changes,
        listed,
        "discard"
      );
      if (conflicts.length > 0) {
        throw await changedSinceRefusal(
          conflicts,
          read,
          setup.names,
          "discarded"
        );
      }
      const keys = stillWaiting(
        read.changes,
        listed.map(change => change.key)
      );
      if (keys.length === 0) {
        return respondMutation("Nothing was left to discard.", {
          discarded: [],
        });
      }
      const { sections, changes } = discardedChanges(
        read.sections,
        read.changes,
        keys,
        {
          ...(setup.by === undefined ? {} : { by: setup.by }),
          at: (setup.now ?? (() => new Date()))().toISOString(),
        }
      );
      // Only the sections a discard puts a value back in, so the Single's
      // guards judge exactly what it changes.
      const data: Record<string, unknown> = { [DESIGN_CHANGES_FIELD]: changes };
      for (const section of ["tokens", "fonts", "classes"] as const) {
        if (!sameStoredValue(sections[section], read.sections[section])) {
          data[section] = sections[section];
        }
      }
      await setup.store.write(data, read);
      return respondMutation(
        keys.length === 1
          ? "1 design change discarded."
          : `${keys.length} design changes discarded.`,
        { discarded: keys }
      );
    }
  );
}

/**
 * The slice of the Direct API the store reads and writes the Single through:
 * the one the shared styles' store uses.
 */
export type DesignChangesDirectApi = SharedStyleDirectApi;

/**
 * The RESOLVED site-style Single, read past its own read permission (the
 * route's declared permission admitted the caller) and written as the caller
 * with the routes' mark, so its guards judge the write.
 */
export function designChangesStore(
  slug: string,
  user: { readonly id: string } | null,
  nextly: DesignChangesDirectApi
): DesignChangesStore {
  return {
    read: async () => {
      // The storage's own read, so the sections and what waits are read as
      // every other reader reads them, SQLite's text included.
      const { stored, rev, changes } = await readStoredSiteStyleVersioned({
        nextly,
        slug,
        overrideAccess: true,
      });
      return { sections: stored, changes, rev };
    },
    write: async (data, from) => {
      await nextly.updateSingle({
        slug,
        data: withVersionFrom(data, from.rev),
        overrideAccess: true,
        context: { ...DESIGN_CHANGES_WRITE_CONTEXT },
        ...(user === null ? {} : { user: { id: user.id } }),
      });
    },
  };
}

/** What the route declarations read of a plugin route's context. */
interface ChangesRouteContext {
  /** Who asks: the design switch is asked of them before anything is read. */
  readonly caller: {
    can(action: string, resource: string): Promise<boolean>;
  } | null;
  readonly self: {
    readonly singles: Readonly<Record<string, string | undefined>>;
  };
  readonly user: { readonly id: string } | null;
  readonly services: {
    readonly users: {
      listUsersByIds(
        ids: string[]
      ): Promise<readonly { id: string; name: string | null }[]>;
    };
  };
}

/** Accounts' names, read through the plugin's user service. */
function accountNames(ctx: ChangesRouteContext): AccountNames {
  return async ids => {
    if (ids.length === 0) return new Map();
    const users = await ctx.services.users.listUsersByIds([...ids]);
    return new Map(
      users.flatMap(user =>
        user.name === null || user.name.trim() === ""
          ? []
          : [[user.id, user.name] as const]
      )
    );
  };
}

/** The two routes, each needing Design's update. */
export function designChangesRoutes<Ctx extends ChangesRouteContext>(setup: {
  readonly defaults: SiteStyleData | undefined;
  readonly nextly: () => Promise<DesignChangesDirectApi>;
  /** What still uses a variable or shared style, for the caller's request. */
  readonly inUse?: (ctx: Ctx) => DesignChangesSetup["inUse"];
}): {
  method: "POST";
  path: string;
  requiredPermission: (scope: PluginRoutePermissionScope) => string;
  handler: (req: Request, ctx: Ctx) => Promise<Response>;
}[] {
  const permission = ({ single }: PluginRoutePermissionScope) =>
    single(SITE_STYLE_SLUG, "update");
  const setupFor = async (ctx: Ctx): Promise<DesignChangesSetup> => {
    const inUse = setup.inUse?.(ctx);
    return {
      store: designChangesStore(
        ctx.self.singles[SITE_STYLE_SLUG] ?? SITE_STYLE_SLUG,
        ctx.user,
        await setup.nextly()
      ),
      by: ctx.user?.id,
      names: accountNames(ctx),
      defaults: setup.defaults,
      ...(inUse === undefined ? {} : { inUse }),
    };
  };
  return [
    {
      method: "POST",
      path: DESIGN_CHANGES_PUBLISH_ROUTE_PATH,
      requiredPermission: permission,
      handler: withDesignSystemRight(async (req: Request, ctx: Ctx) =>
        publishDesignChanges(req, await setupFor(ctx))
      ),
    },
    {
      method: "POST",
      path: DESIGN_CHANGES_DISCARD_ROUTE_PATH,
      requiredPermission: permission,
      handler: withDesignSystemRight(async (req: Request, ctx: Ctx) =>
        discardDesignChanges(req, await setupFor(ctx))
      ),
    },
  ];
}
