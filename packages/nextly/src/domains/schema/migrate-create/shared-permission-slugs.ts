/**
 * Two declared permissions with one slug, refused before anything is written.
 *
 * A permission is its action and resource, and its slug is the two joined, so
 * `read-internal` on `documents` and `read` on `internal-documents` have one
 * slug between them. A stored permission has its slug alone, so the second one
 * is never stored, no role can be given it, and `nextly migrate` ends with an
 * error over the two. So where a migration is written or asked for, the two
 * are named: refused where the app can change one of them, which is a line of
 * its own configuration, or where a Schema Builder save makes the collection
 * or the Single that brings the pair. Any other pair is a warning: a plugin's
 * permission is not the app's to change, and an entity that is there is not
 * renamed lightly, so a refusal could leave the app with no way on.
 *
 * What applies migrations doesn't ask, so nothing here stops a deploy or a
 * start: the seeding of permissions names the two.
 *
 * @module domains/schema/migrate-create/shared-permission-slugs
 */

import { NextlyError } from "../../../errors/nextly-error";
import { permissionSlug } from "../../../schemas/_zod/rbac";
import {
  builtInEntityPermissions,
  workflowEntityPermissions,
} from "../../auth/services/entity-permission-spelling";

import type { JudgedEntity } from "./addresses";
import type { DeclaredPermissionSources } from "./declared-permissions";

/** A declared permission and who declares it, as a message names them. */
interface Declared {
  action: string;
  resource: string;
  by: string;
}

/** Two permissions that would be stored under one slug. */
export interface SharedPermissionSlug {
  slug: string;
  pair: readonly [Declared, Declared];
}

/** `(action, resource)` as one key; permissions are identified by the pair, in any case. */
const identity = (p: { action: string; resource: string }) =>
  `${p.action.toLowerCase()}\u0000${p.resource.toLowerCase()}`;

/** An entity as a message names it: what declares its built-in permissions. */
const entityNamed = (kind: "collection" | "single", slug: string) =>
  `the ${kind === "single" ? "Single" : "collection"} "${slug}"`;
const APP = "the app";

/** Whether `declared` is one of `entity`'s built-in ones: a field group has none, though it may share a slug. */
const isOf = ({ kind, slug }: JudgedEntity, { by }: Declared): boolean =>
  kind !== "fieldGroup" && by === entityNamed(kind, slug);

/** Every permission declared, in the order the seeder stores them. */
function declaredBy(
  sources: DeclaredPermissionSources,
  core: readonly { action: string; resource: string }[]
): Declared[] {
  const named = (by: string) => (p: { action: string; resource: string }) => ({
    action: p.action,
    resource: p.resource,
    by,
  });
  return [
    ...core.map(named("Nextly")),
    ...sources.collections.flatMap(({ slug }) =>
      builtInEntityPermissions("collection", slug).map(
        named(entityNamed("collection", slug))
      )
    ),
    ...sources.singles.flatMap(({ slug }) =>
      builtInEntityPermissions("single", slug).map(
        named(entityNamed("single", slug))
      )
    ),
    ...sources.custom.map(p =>
      named(p.source === "app" ? APP : `the plugin "${p.owner}"`)(p)
    ),
    ...sources.workflows.flatMap(({ workflow, collections, singles }) =>
      [...collections, ...singles].flatMap(slug =>
        workflowEntityPermissions(slug, workflow).map(
          named(`the workflow of "${slug}"`)
        )
      )
    ),
  ];
}

/** Each two permissions of `sources` and `core`, Nextly's own, that share a slug. */
export function sharedPermissionSlugs(
  sources: DeclaredPermissionSources,
  core: readonly { action: string; resource: string }[]
): SharedPermissionSlug[] {
  const first = new Map<string, Declared>();
  const pairs = new Map<string, SharedPermissionSlug>();
  for (const declared of declaredBy(sources, core)) {
    const slug = permissionSlug(declared.action, declared.resource);
    const holder = first.get(slug);
    if (holder === undefined) first.set(slug, declared);
    else if (identity(holder) !== identity(declared)) {
      pairs.set(`${slug}\u0000${identity(declared)}`, {
        slug,
        pair: [holder, declared],
      });
    }
  }
  return [...pairs.values()];
}

/** What to do where the app declares one of the two: a role holds a permission, not its name. */
const RENAME_OURS =
  "Give the app's own another action or resource, then give the renamed permission to the roles that need it: they keep the old one.";
const renameEntity = ({ kind }: JudgedEntity) =>
  `Give the ${kind === "single" ? "Single" : "collection"} another name.`;
const NOT_OURS =
  "`nextly migrate` ends with exit code 1 until one of the two has another action or resource. A plugin's permission is its author's to change.";

/** What is said of one pair: both permissions, who declares each, and `change`, what to do. */
function sharedPermissionSlugMessage(
  { slug, pair }: SharedPermissionSlug,
  change: string
): string {
  const [one, other] = pair.map(
    ({ action, resource, by }) =>
      `"${action}" on "${resource}" (declared by ${by})`
  );
  return `Two permissions would both be stored as "${slug}": ${one} and ${other}. Only one of them can be, so no role could be given the other. ${change}`;
}

/**
 * Names each two permissions `sources` declare under one slug: throws where
 * the app declares one of them itself, and warns of the rest. `made` is the
 * one entity a save makes: a pair one of its own permissions is in is refused
 * then, and no other is said, being no doing of that save.
 */
export function assertNoSharedPermissionSlugs(args: {
  sources: DeclaredPermissionSources;
  core: readonly { action: string; resource: string }[];
  made?: JudgedEntity;
  logger: { error(message: string): void; warn(message: string): void };
}): void {
  const { sources, core, made, logger } = args;
  const refused: string[] = [];
  for (const shared of sharedPermissionSlugs(sources, core)) {
    const isOurs = shared.pair.some(p =>
      made === undefined ? p.by === APP : isOf(made, p)
    );
    if (isOurs) {
      const change = made === undefined ? RENAME_OURS : renameEntity(made);
      refused.push(sharedPermissionSlugMessage(shared, change));
    } else if (made === undefined) {
      logger.warn(sharedPermissionSlugMessage(shared, NOT_OURS));
    }
  }
  if (refused.length === 0) return;
  for (const message of refused) logger.error(message);
  throw NextlyError.validation({
    errors: refused.map(message => ({
      path: "permissions",
      code: "PERMISSION_SLUG_SHARED",
      message,
    })),
    logContext: { reason: "shared-permission-slugs", refusals: refused },
  });
}
