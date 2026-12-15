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
 * A publish names each change as the author's list showed it: the value the
 * live site used and the value waiting. Each is judged against the Single as
 * it is now, value by value. Where someone has since published that value
 * differently, or changed the waiting value, the publish is refused, naming
 * the value and who changed it, rather than putting live something the author
 * never saw or overwriting what someone else put live. A change that went
 * live exactly as listed is no conflict. Nothing is published from a refused
 * request: a publish is one write.
 *
 * A change made after the list was opened, of a value it does not name, is
 * left waiting: it was not shown.
 *
 * A discard names each change with the waiting value it was shown, and is
 * refused the same way where someone has changed that value since. Both
 * record who settled each value, which a later refusal names.
 *
 * @module site-style-changes-route
 */
import {
  NextlyError,
  respondMutation,
  type PluginRoutePermissionScope,
} from "@nextlyhq/plugin-sdk";
import { z } from "nextly/zod";

import { withVersionFrom } from "./document-version";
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
  DESIGN_CHANGES_WRITE_CONTEXT,
  readStoredSiteStyleVersioned,
  SITE_STYLE_SLUG,
  undefinedSharedStyleVariables,
  undefinedSharedStyleVariablesRefusal,
} from "./site-style-storage";
import { retryOnStale } from "./stale-retry";
import { sameStoredValue } from "./stored-json";

/** One side of a listed change, as the list showed it. */
const ValueSide = z.strictObject({
  had: z.boolean(),
  value: z.unknown().optional(),
});

const ValueKey = z.string().min(3).max(300);

const PublishBody = z.strictObject({
  changes: z
    .array(
      z.strictObject({ key: ValueKey, before: ValueSide, after: ValueSide })
    )
    .min(1)
    .max(DESIGN_CHANGES_MAX),
});

const DiscardBody = z.strictObject({
  changes: z
    .array(z.strictObject({ key: ValueKey, after: ValueSide }))
    .min(1)
    .max(DESIGN_CHANGES_MAX),
});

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

/** Publish the listed changes, judged value by value against the Single now. */
export async function publishDesignChanges(
  req: Request,
  setup: DesignChangesSetup
): Promise<Response> {
  const parsed = PublishBody.safeParse(await jsonBody(req));
  if (!parsed.success) {
    throw invalidRequest(
      `Name between 1 and ${DESIGN_CHANGES_MAX} design changes, each with its key, before and after.`
    );
  }
  const listed = (parsed.data satisfies DesignChangesPublishRequest).changes;
  return retryOnStale(
    () => setup.store.read(),
    async read => {
      const conflicts = designChangeConflicts(
        read.sections,
        read.changes,
        listed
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
      // The design as it would go live must still resolve: a shared style
      // published without a variable it names, still waiting, would style
      // every page wearing it with nothing.
      const liveNow = publishedSections(read.sections, read.changes);
      const liveNext = publishedSections(read.sections, next);
      const added = undefinedSharedStyleVariables(setup.defaults, {
        classes: liveNext.classes,
        held: liveNow.classes,
        tokens: liveNext.tokens,
      });
      if (added.length > 0) throw undefinedSharedStyleVariablesRefusal(added);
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
  const parsed = DiscardBody.safeParse(await jsonBody(req));
  if (!parsed.success) {
    throw invalidRequest(
      `Name between 1 and ${DESIGN_CHANGES_MAX} design changes, each with its key and after.`
    );
  }
  const listed = (parsed.data satisfies DesignChangesDiscardRequest).changes;
  return retryOnStale(
    () => setup.store.read(),
    async read => {
      const conflicts = discardConflicts(read, listed);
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
 * The listed changes still waiting whose value someone changed since the
 * list was shown, each naming who did.
 */
function discardConflicts(
  read: DesignChangesRead,
  listed: DesignChangesDiscardRequest["changes"]
): DesignChangeConflict[] {
  const now = designValues(read.sections);
  return listed.flatMap(change => {
    const waiting = read.changes.pending[change.key];
    if (waiting === undefined) return [];
    const current = now.has(change.key)
      ? { had: true, value: now.get(change.key) }
      : { had: false };
    if (sameDesignSide(current, change.after)) return [];
    return [
      {
        key: change.key,
        ...(waiting.by === undefined ? {} : { by: waiting.by }),
      },
    ];
  });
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
export function designChangesRoutes(setup: {
  readonly defaults: SiteStyleData | undefined;
  readonly nextly: () => Promise<DesignChangesDirectApi>;
}): {
  method: "POST";
  path: string;
  requiredPermission: (scope: PluginRoutePermissionScope) => string;
  handler: (req: Request, ctx: ChangesRouteContext) => Promise<Response>;
}[] {
  const permission = ({ single }: PluginRoutePermissionScope) =>
    single(SITE_STYLE_SLUG, "update");
  const setupFor = async (
    ctx: ChangesRouteContext
  ): Promise<DesignChangesSetup> => ({
    store: designChangesStore(
      ctx.self.singles[SITE_STYLE_SLUG] ?? SITE_STYLE_SLUG,
      ctx.user,
      await setup.nextly()
    ),
    by: ctx.user?.id,
    names: accountNames(ctx),
    defaults: setup.defaults,
  });
  return [
    {
      method: "POST",
      path: DESIGN_CHANGES_PUBLISH_ROUTE_PATH,
      requiredPermission: permission,
      handler: async (req, ctx) =>
        publishDesignChanges(req, await setupFor(ctx)),
    },
    {
      method: "POST",
      path: DESIGN_CHANGES_DISCARD_ROUTE_PATH,
      requiredPermission: permission,
      handler: async (req, ctx) =>
        discardDesignChanges(req, await setupFor(ctx)),
    },
  ];
}

/** Whether two sides of one value say the same. */
function sameDesignSide(
  a: { readonly had: boolean; readonly value?: unknown },
  b: { readonly had: boolean; readonly value?: unknown }
): boolean {
  return a.had === b.had && (!a.had || sameStoredValue(a.value, b.value));
}
