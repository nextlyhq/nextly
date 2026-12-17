/**
 * The local door's handle to the site's data: the Direct API.
 *
 * Kept apart from `local-door.ts`, which says who a local run acts as: the
 * Direct API reaches most of the service graph, and who the door acts as is
 * answered without it, so a module that only asks that does not load it.
 *
 * @module operations/run/local-site
 * @experimental
 */
import { Nextly } from "../../direct-api/nextly";

import type { SiteHandles } from "./request";

/**
 * The local door's handle to the site's data: the Direct API checked as the
 * person for `person` access, and trusted for `maintenance`, the one kind
 * that runs without access checks. The service layer must be booted.
 */
export const LOCAL_SITE: SiteHandles = Object.freeze<SiteHandles>({
  forAccess(access) {
    return access.kind === "person"
      ? { nextly: new Nextly({ user: { id: access.person.id } }) }
      : { nextly: new Nextly({ overrideAccess: true }) };
  },
});
