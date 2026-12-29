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
 * Not told of one a workflow attached to the entity seeds (`isOfWorkflow`): a
 * step's own permission (`sign-off` on Posts) is asked for by its action and its
 * collection, never by its slug, and declaring it, to open it to a preset role, is
 * as it should be. The same action on anything else is told.
 *
 * @module plugins/permissions/action-hyphen-check
 */
import type { Logger } from "../../shared/types";

import type { CollectedPermission } from "./collect-permissions";

/** Whether an attached workflow seeds a permission itself (`workflowSeededPermissions`). */
type IsOfWorkflow = (permission: {
  action: string;
  resource: string;
}) => boolean;

/** One line for each declared permission whose action holds a hyphen, naming who declares it. */
export function hyphenatedActionLines(
  permissions: readonly CollectedPermission[],
  isOfWorkflow: IsOfWorkflow
): string[] {
  return permissions
    .filter(each => each.action.includes("-") && !isOfWorkflow(each))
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
  isOfWorkflow: IsOfWorkflow,
  logger: Logger
): void {
  for (const line of hyphenatedActionLines(permissions, isOfWorkflow)) {
    logger.warn?.(line);
  }
}
