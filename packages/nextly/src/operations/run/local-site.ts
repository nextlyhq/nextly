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
import { getService } from "../../di/service-access";
import { Nextly } from "../../direct-api/nextly";

import { onlyForAI, personIdentity } from "./ai-caller";
import type { SiteHandles } from "./request";

/**
 * The local door's handle to the site's data: the Direct API checked as the
 * person for `person` access, and trusted for `maintenance`, the one kind
 * that runs without access checks. The service layer must be booted.
 *
 * An AI run here is the local owner's own, with no agent named: who types at
 * this machine isn't known.
 */
export const LOCAL_SITE: SiteHandles = Object.freeze<SiteHandles>({
  forAccess(access) {
    return access.kind === "person"
      ? { nextly: new Nextly({ user: { id: access.person.id } }) }
      : { nextly: new Nextly({ overrideAccess: true }) };
  },
  aiCallerFor: (source, person) =>
    onlyForAI(source, {
      identity: () =>
        personIdentity(getService("adapter"), person.id, {
          kind: "local-owner",
        }),
      agent: null,
    }),
});
