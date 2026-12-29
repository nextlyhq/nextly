/**
 * Declared permissions no check by slug can ask for: those whose action holds a
 * hyphen.
 *
 * A permission is asked for by its slug, `<action>-<resource>`, by a route's
 * `requiredPermission`, `ctx.caller.can` and a widget alike, and a slug is read
 * back at its first hyphen (`routes/permission-slug`). So `sign-off` on `orders`
 * is asked as `sign` on `off-orders`, which nobody holds: everyone but a
 * super-admin is refused, whatever their role was given.
 *
 * Told, not refused: a plugin that declares one may already be installed, and
 * what it declares still works where nothing asks for it by its slug.
 *
 * Not told of an action a workflow of the site names: a step's own permission
 * (`sign-off`) is asked for by its action and its collection, never by its slug,
 * and declaring it, to open it to a preset role, is as it should be.
 *
 * @module plugins/permissions/action-hyphen-check
 */
import { workflowPermissionActions } from "../../domains/workflows/permissions";
import type { Workflow } from "../../domains/workflows/types";
import type { Logger } from "../../shared/types";

import type { CollectedPermission } from "./collect-permissions";

/** Where a configuration holds the site's workflows: listed, or attached to an entity. */
export interface WorkflowsOfSite {
  workflows?: readonly Workflow[];
  collections?: readonly { workflow?: Workflow }[];
  singles?: readonly { workflow?: Workflow }[];
}

/** Every action the site's workflows name, in lower case. */
function workflowActions(site: WorkflowsOfSite): ReadonlySet<string> {
  const attached = [...(site.collections ?? []), ...(site.singles ?? [])];
  return new Set(
    [...(site.workflows ?? []), ...attached.map(({ workflow }) => workflow)]
      // One without steps, or with a step not whole, is refused by its own check, which this one
      // runs before.
      .filter(workflow => Array.isArray(workflow?.steps))
      .flatMap(workflow => workflowPermissionActions(workflow as Workflow))
      .filter(action => typeof action === "string")
      .map(action => action.toLowerCase())
  );
}

/** One line for each declared permission whose action holds a hyphen, naming who declares it. */
export function hyphenatedActionLines(
  permissions: readonly CollectedPermission[],
  site: WorkflowsOfSite = {}
): string[] {
  const ofWorkflows = workflowActions(site);
  return permissions
    .filter(
      ({ action }) =>
        action.includes("-") && !ofWorkflows.has(action.toLowerCase())
    )
    .map(
      ({ action, slug, source, owner }) =>
        `Permission "${slug}", declared by ${source === "plugin" ? `the plugin "${owner}"` : "the Nextly config"}, has a hyphen in its action "${action}". ` +
        `A permission's action is read up to the first hyphen of its slug, so a route or a widget that asks for "${slug}" refuses everyone but a super-admin. ` +
        `Use an action of one word. A later release will refuse to start with it.`
    );
}

/** Tells each at the start, one warning apiece. */
export function warnHyphenatedActions(
  permissions: readonly CollectedPermission[],
  site: WorkflowsOfSite,
  logger: Logger
): void {
  for (const line of hyphenatedActionLines(permissions, site)) {
    logger.warn?.(line);
  }
}
