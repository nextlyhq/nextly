/**
 * What the person the command line acts as may do, asked as the collection gate asks it where no
 * access-control service is running: the permission read from the command's own database, with
 * the super-admin bypass (`hasPermission` with the connection and its dialect). A command has no
 * booted server, so this is the answer the gate's `permissionWithoutService` gives it; a
 * collection's code-defined `access` rule is judged only by a running server.
 *
 * Every permission is spelled as stored (`update-posts`), by `permissionSlug`.
 *
 * @module cli/local-owner/permitted
 * @experimental
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import { permissionSlug } from "../../schemas/_zod/rbac";
import { hasPermission } from "../../services/lib/permissions";

import type { ResolvedPerson } from "./person";

/** Whether `person` holds `action` on the collection or Single `resource`. */
function holds(
  adapter: DrizzleAdapter,
  person: Pick<ResolvedPerson, "userId">,
  action: string,
  resource: string
): Promise<boolean> {
  return hasPermission(
    person.userId,
    action,
    resource,
    adapter.getDrizzle(),
    adapter.getCapabilities().dialect
  );
}

/**
 * The permissions `person` lacks of `action` on each of `resources`, spelled as stored, in the
 * order given; none when they hold every one.
 */
export async function missingPermissions(
  adapter: DrizzleAdapter,
  person: Pick<ResolvedPerson, "userId">,
  action: string,
  resources: Iterable<string>
): Promise<string[]> {
  const missing: string[] = [];
  for (const resource of new Set(resources)) {
    if (!(await holds(adapter, person, action, resource))) {
      missing.push(permissionSlug(action, resource));
    }
  }
  return missing;
}

/** The resources of `resources` on which `person` holds `action`. */
export async function permittedResources(
  adapter: DrizzleAdapter,
  person: Pick<ResolvedPerson, "userId">,
  action: string,
  resources: Iterable<string>
): Promise<Set<string>> {
  // Read once: an iterable may be a generator, which a second pass would find empty.
  const asked = [...new Set(resources)];
  const missing = new Set(
    await missingPermissions(adapter, person, action, asked)
  );
  return new Set(
    asked.filter(resource => !missing.has(permissionSlug(action, resource)))
  );
}
