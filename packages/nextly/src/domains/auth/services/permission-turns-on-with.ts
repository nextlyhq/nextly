/**
 * Which permissions the role editor turns on with a permission an admin
 * gives: the holdings a plugin declared for it
 * (`grantOnCreationToHoldersOf`), spelled out as slugs.
 *
 * The rule that grants a narrowing permission to existing holders on upgrade
 * applies once, to the roles there then. A role an admin makes afterwards
 * the usual way, by raising a collection to Can edit, should get the same
 * answer: so the permission list says, for each such permission, the slugs
 * that turn it on (`turnsOnWith`), and the role editor turns it on when one
 * of them is given, for the admin to turn off. A role made through the API
 * or in code holds exactly what it is given.
 *
 * @module domains/auth/services/permission-turns-on-with
 */
import type { PluginPermission } from "../../../plugins/contributions";
import { permissionSlug } from "../../../schemas/_zod/rbac";

import { heldPermissionsOf, type EntitySchemas } from "./permission-holdings";

/** A listed permission, as far as this reads it. */
interface ListedPermission {
  action: string;
  resource: string;
  owner: string | null;
}

/** The plugins as booted, as far as their declared permissions go. */
type DeclaringPlugin = {
  readonly name: string;
  readonly contributes?: { readonly permissions?: readonly PluginPermission[] };
};

/** What working the slugs out needs. */
export interface TurnsOnWithDeps {
  /** The plugins the site booted with; absent, nothing turns on with anything. */
  readonly plugins: readonly DeclaringPlugin[] | undefined;
  /**
   * Every collection and Single with its fields as stored, and the field
   * groups they reference; read at most once.
   */
  readonly schemas: () => Promise<EntitySchemas>;
}

/**
 * Each listed permission, with `turnsOnWith` where its declaration names
 * holders. The declaration is matched by owner, action and resource, the
 * last two in lower case as the seeder matches rows.
 */
export async function withTurnsOnWith<P extends ListedPermission>(
  permissions: readonly P[],
  deps: TurnsOnWithDeps
): Promise<Array<P & { turnsOnWith?: string[] }>> {
  let schemas: EntitySchemas | undefined;
  // A registry that can't be read turns nothing on by field type: the list
  // is still answered, and the admin decides each switch by hand.
  const readOnce = async () =>
    (schemas ??= await deps
      .schemas()
      .catch(() => ({ entities: [], fieldGroups: new Map() })));
  const out: Array<P & { turnsOnWith?: string[] }> = [];
  for (const permission of permissions) {
    const holdings = declaredHoldings(permission, deps.plugins);
    if (holdings === undefined) {
      out.push(permission);
      continue;
    }
    const held = await heldPermissionsOf(holdings, readOnce);
    out.push({
      ...permission,
      turnsOnWith: [
        ...new Set(
          held.map(({ action, resource }) => permissionSlug(action, resource))
        ),
      ],
    });
  }
  return out;
}

/** The holdings the declaring plugin named for one listed permission. */
function declaredHoldings(
  permission: ListedPermission,
  plugins: readonly DeclaringPlugin[] | undefined
): PluginPermission["grantOnCreationToHoldersOf"] {
  if (permission.owner === null || plugins === undefined) return undefined;
  const plugin = plugins.find(entry => entry.name === permission.owner);
  const declared = plugin?.contributes?.permissions?.find(
    entry =>
      entry.action.toLowerCase() === permission.action.toLowerCase() &&
      entry.resource.toLowerCase() === permission.resource.toLowerCase()
  );
  const holdings = declared?.grantOnCreationToHoldersOf;
  return holdings === undefined || holdings.length === 0 ? undefined : holdings;
}
