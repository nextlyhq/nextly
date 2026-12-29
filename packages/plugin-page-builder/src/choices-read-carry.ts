/**
 * The components' read, carried once to the roles that held the retired
 * layouts read.
 *
 * The header & footer choices route used to admit a caller holding `read` on
 * the layouts collection, the header & footer sets' storage, which is gone.
 * It now admits `read` on the components the parts name, or the
 * builder-drawing admission (`layout-choices-route`). Every built-in role
 * that held the old read holds the new one, so no preset role may do less
 * than it could. A role an administrator made may hold the old read alone,
 * and that role would lose the picker.
 *
 * So the first start grants the components' read to every role that holds
 * the retired one, through the Direct API's role writer, which locks the
 * role's row, records the change and retires the access caches as every
 * grant does. Nothing is granted here that reading the roles does not ask
 * for: a role holding the new read already, and one holding neither read,
 * is left as it is. The retired read is left on the role too; taking it off
 * is the migrate cleanup's own act.
 *
 * ## Once, so a later choice stands
 *
 * The carry is not a preset: it brings roles to a shape the upgrade asks
 * for, once. An administrator who takes the components' read away from a
 * role afterwards must find it taken, so a later start grants nothing. That
 * once is a row of the plugin's own options table, written after the grants:
 * a run that fails part way writes no row, and the next start tries again,
 * where a role it reached already gains nothing. Two starts carrying at once
 * write the same grants, and the row's unique name lets only one of them
 * record it (`fill-mark`).
 *
 * ## How the run is reached
 *
 * The boot calls {@link carryChoicesReadAtStart} without awaiting it, and
 * every failure is caught and logged, exactly as the starter seed's start
 * call is (`default-layout/install`): a throw from `onReady` fails the boot,
 * and a carry that could not run is not lost, since the next start tries
 * again. It runs after the boot has finished, because it reads the Direct
 API, which serves once the boot does.
 *
 * @module choices-read-carry
 */
import {
  isUniqueViolation,
  type PluginDatabase,
} from "@nextlyhq/plugin-sdk/schema";
import type { Nextly } from "nextly";

import { COMPONENTS_SLUG } from "./collections/components";
import { siteOptions } from "./schema/tables";
import { readSiteOption } from "./site-option-read";

/**
 * The options-table row the carry is recorded under, once written, for good.
 * The names are the stores' own, as `fill-mark`'s and `starter-record`'s are.
 */
export const CHOICES_READ_CARRIED_OPTION = "choices-read-carried";

/** The value the marker holds: no facts, only that the carry ran. */
const CARRIED = "done";

/**
 * The resource the retired read was a read OF: the name the header & footer
 * sets were kept under, as the answer still names it
 * (`layout-choices-route`). A permission is one action on one resource, so
 * the retired read is `read` on this, however its slug is spelled.
 */
const RETIRED_LAYOUTS_RESOURCE = "layouts";

/** How many roles, and permissions, one read answers. */
const PAGE = 100;

/** What the carry needs, the Direct API aside. */
export interface ChoicesReadCarryDeps {
  /** Where the site's components live, as the host resolved the collection. */
  readonly components: string;
  /** The plugin's own database, which the marker is a row of. */
  readonly db: Pick<PluginDatabase, "select" | "insert" | "table">;
  /** Which database, so a lost race to write the marker is recognised. */
  readonly dialect: Parameters<typeof isUniqueViolation>[0];
  readonly warn: (message: string, meta?: Record<string, unknown>) => void;
}

/**
 * The Direct API surface the carry reads and writes through. The write is
 * stated structurally: `roles.addPermission` adds under the lock on the
 * role's row (the Direct API's own roles writer for one permission) and
 * answers the mutation shape with whether the role gained the grant, and the
 * integration test drives it through the real instance.
 */
export type ChoicesReadCarryDirectApi = Omit<
  Pick<Nextly, "roles" | "permissions">,
  "roles"
> & {
  roles: Pick<Nextly["roles"], "find" | "getPermissions"> & {
    addPermission(args: {
      roleId: string;
      action: string;
      resource: string;
      overrideAccess: true;
    }): Promise<{ message: string; item: { added: boolean } }>;
  };
};

/**
 * The collection whose read the choices route admits by — and whose read
 * the carry therefore grants: the component store's own collection first,
 * as `layoutChoicesAdmission` reads it, then the host's rename of the
 * built-in Components collection, then the built-in slug.
 */
export function choicesReadTargetCollection(
  opts: {
    componentReadiness?: { collection?: string } | false;
  },
  self: { collections: Record<string, string | undefined> }
): string {
  const readiness = opts.componentReadiness;
  const fromStore =
    readiness === false || readiness === undefined
      ? undefined
      : readiness.collection;
  return fromStore ?? self.collections[COMPONENTS_SLUG] ?? COMPONENTS_SLUG;
}

/**
 * Carry the components' read once the boot has finished. NOT awaited by the
 * caller, and that is required rather than a shortcut: `onReady` runs inside
 * service registration, before the Direct API will serve, so the carry waits
 * for the boot to finish (`getCachedNextly` shares the boot's own promise)
 * and then runs. Awaiting that from `onReady` would wait on the boot the
 * call is part of. Every failure is caught and logged, because a throw from
 * `onReady` fails the boot, and a carry that could not run writes no marker,
 * so the next start tries again.
 */
export function carryChoicesReadAtStart(
  deps: ChoicesReadCarryDeps
): Promise<void> {
  const run = carryAtStart(deps);
  lastCarry = run;
  return run;
}

/** The last start's carry, kept so it can be waited for. */
let lastCarry: Promise<void> | undefined;

/**
 * The carry the last start began, to wait for: it never rejects, since it
 * catches and logs every failure. Undefined before any start has carried.
 */
export function lastCarryAtStart(): Promise<void> | undefined {
  return lastCarry;
}

/** {@link carryChoicesReadAtStart}'s run. */
async function carryAtStart(deps: ChoicesReadCarryDeps): Promise<void> {
  try {
    const { getCachedNextly } = await import("@nextlyhq/plugin-sdk");
    // The instance answers the structural surface above; the assertion names
    // the seam, and the integration test drives it through the real API.
    await carryChoicesRead({
      ...deps,
      nextly: (await getCachedNextly()) as unknown as ChoicesReadCarryDirectApi,
    });
  } catch (error) {
    deps.warn(
      "[page-builder] the components' read could not be carried to the roles holding the retired layouts read; the next start will try again",
      { error: error instanceof Error ? error.message : String(error) }
    );
  }
}

/**
 * Grant the components' read to every role that holds the retired one, and
 * record the carry. A start that finds the marker reads nothing else; the
 * carry is what every start after the first skips.
 */
export async function carryChoicesRead(
  deps: ChoicesReadCarryDeps & { readonly nextly: ChoicesReadCarryDirectApi }
): Promise<void> {
  if ((await readSiteOption(deps.db, CHOICES_READ_CARRIED_OPTION)) !== null) {
    return;
  }
  // Nothing to grant where the components have no read: a permission no row
  // names can sit on no role, so there is nothing to carry and nothing a
  // retry would do differently. Marked done, like an install whose cleanup
  // has already retired the old read. The add below names the permission by
  // its action and resource and creates no row, so the read must be here
  // before any role is granted it.
  if ((await readComponentsRead(deps)) !== null) {
    await carryToRoles({ ...deps, liveReads: await liveReadResources(deps) });
  }
  // LAST, in the seed's own order (`ensure-default`): a carry that fails
  // part way writes no marker, so the next start retries whole.
  await markCarried(deps);
}

/** One permission, as a holding names it. */
interface HeldRead {
  readonly id: string;
  readonly action: string;
  readonly resource: string;
}

/**
 * The resources a live `read` permission names — the permissions this
 * install still declares, from the catalogue's own list, whose orphaned
 * rows stay off it. A retired collection's read is not here: an upgraded
 * site's retired layouts read is named for whatever the collection was
 * called when it was seeded, a host's rename included, and sits only on
 * the roles that hold it.
 */
async function liveReadResources(
  deps: ChoicesReadCarryDeps & { readonly nextly: ChoicesReadCarryDirectApi }
): Promise<Set<string>> {
  const live = new Set<string>();
  for (let page = 1; ; page += 1) {
    const found = await deps.nextly.permissions.find({
      action: "read",
      limit: PAGE,
      page,
      overrideAccess: true,
    });
    for (const permission of found.items) {
      live.add(permission.resource.toLowerCase());
    }
    if (!found.meta.hasNext) return live;
  }
}

/**
 * The components' read, looked up by its action and resource. The list
 * matches a text by contains, so the exact pair is picked from what it
 * answered; a resource of another collection may contain this one's name.
 */
async function readComponentsRead(
  deps: ChoicesReadCarryDeps & { readonly nextly: ChoicesReadCarryDirectApi }
): Promise<HeldRead | null> {
  for (let page = 1; ; page += 1) {
    const found = await deps.nextly.permissions.find({
      action: "read",
      resource: deps.components,
      limit: PAGE,
      page,
      overrideAccess: true,
    });
    const exact = found.items.find(
      permission =>
        permission.action.toLowerCase() === "read" &&
        permission.resource.toLowerCase() === deps.components.toLowerCase()
    );
    if (exact !== undefined) return exact;
    if (!found.meta.hasNext) return null;
  }
}

/**
 * Grant the components' read to every role that holds the retired layouts
 * read and not the new one. A role's holdings are read with its grants, the
 * retired one among them: a permission nothing declares any more is off the
 * permission list, but a role holding it is read as holding it, which is
 * the state an upgraded site's custom role is in.
 *
 * The retired read is known by what a role holding it holds, narrowed by
 * what this install declares: a read names a layout when its resource does
 * and nothing live names it. The layouts collection's permission was seeded
 * under whatever the collection was called when it was declared, a host's
 * rename included, so the resource a role holds keeps that name ("layouts"
 * and "site_layouts" are both retired reads). A live collection whose
 * resource merely contains the word ("layout_templates") is not one, and
 * its holders are carried nothing.
 */
async function carryToRoles(
  deps: ChoicesReadCarryDeps & {
    readonly nextly: ChoicesReadCarryDirectApi;
    readonly liveReads: ReadonlySet<string>;
  }
): Promise<void> {
  for (let page = 1; ; page += 1) {
    const roles = await deps.nextly.roles.find({
      limit: PAGE,
      page,
      overrideAccess: true,
    });
    for (const role of roles.items) {
      const held = await deps.nextly.roles.getPermissions({
        id: role.id,
        overrideAccess: true,
      });
      const heldRetiredRead = held.some(
        permission =>
          permission.action.toLowerCase() === "read" &&
          (permission.resource.toLowerCase() === RETIRED_LAYOUTS_RESOURCE ||
            (permission.resource.toLowerCase().includes("layout") &&
              !deps.liveReads.has(permission.resource.toLowerCase())))
      );
      const heldComponentsRead = held.some(
        permission =>
          permission.action.toLowerCase() === "read" &&
          permission.resource.toLowerCase() === deps.components.toLowerCase()
      );
      if (!heldRetiredRead || heldComponentsRead) continue;
      // Added, not replaced: the writer reads what the role holds under the
      // lock on the role's row and adds the one read to that, so an
      // administrator's change landing while the carry runs is kept — a
      // replace from the list this loop read would take it back off.
      const { item } = await deps.nextly.roles.addPermission({
        roleId: role.id,
        action: "read",
        resource: deps.components,
        overrideAccess: true,
      });
      if (item.added) {
        deps.warn(
          "[page-builder] a role holding the retired layouts read was granted the components' read, which the header & footer choices are read by",
          { role: role.slug }
        );
      }
    }
    if (!roles.meta.hasNext) return;
  }
}

/** Record the carry. Another start's row already there is the same fact. */
async function markCarried(deps: ChoicesReadCarryDeps): Promise<void> {
  try {
    await deps.db.insert(siteOptions, {
      name: CHOICES_READ_CARRIED_OPTION,
      value: CARRIED,
    });
  } catch (error) {
    if (!isUniqueViolation(deps.dialect, error)) throw error;
  }
}
