/**
 * The project's saved sites, as the command line hands them to an operation
 * that reads from them (`OperationContext.savedSites`).
 *
 * Each site is reached the way every run on a saved site is
 * (`cli/door-client/site-run`): its discovery document, the person's own
 * sign-in or an agent's pass, and the door's answer of who that is and what
 * the site says of itself. Only the command line's runner imports this
 * module, never the operation list, so an app's build, which loads the
 * list for the command door, never reaches the sign-in keychain.
 *
 * Only an operation the site lists as a read is run: a read on the person's
 * machine can't set off a change on a site.
 *
 * @module operations/run/saved-sites-client
 * @experimental
 */
import {
  reachSite,
  realSiteDoorDeps,
  runOnSite,
} from "../../cli/door-client/site-run";
import { siteCallFailed } from "../../cli/errors/areas/sites";
import { NextlyError } from "../../errors/nextly-error";
import type { OperationReachedSite, OperationSavedSites } from "../definition";

/**
 * The saved sites of the project in `projectFolder`, reached as this
 * machine's sign-ins (or an agent's passes) to them.
 *
 * @experimental
 */
export function savedSitesOf(projectFolder: string): OperationSavedSites {
  const deps = realSiteDoorDeps(projectFolder);
  return Object.freeze<OperationSavedSites>({
    async reach(name, operation): Promise<OperationReachedSite> {
      const site = await reachSite(name, deps, operation);
      /** The site's own level for `id`, from its discovery document. */
      const levelOf = (id: string) =>
        site.discovery.operations.find(offered => offered.id === id)?.level;
      return Object.freeze<OperationReachedSite>({
        name: site.saved.name,
        url: site.saved.url,
        schemaVersion: site.report.schemaVersion,
        async read(id, input) {
          if (levelOf(id) !== "read") {
            throw NextlyError.forbidden({
              logContext: {
                reason: "saved-site-read-not-a-read",
                operation: id,
                level: levelOf(id) ?? null,
              },
            });
          }
          const answer = await runOnSite(
            site,
            { operation: id, input, dryRun: false },
            deps.fetch
          );
          if (answer.status !== "done") {
            throw siteCallFailed(site.saved.url, 200, {
              code: null,
              message: "Its answer is not one this command line can read.",
            });
          }
          return answer.result;
        },
      });
    },
  });
}
