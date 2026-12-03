/**
 * Where forms are placed on the site, for the Forms admin: the pages a form
 * is on, read from the page builder through its `forms` service when it is
 * installed.
 *
 * - `GET /forms/:id/placements`: the pages form `id` is on, named as the
 *   person may read them, those they may not counted (`hidden`), and whether
 *   that is all of them (`complete`), for "Used on N pages" and the questions
 *   before Delete and Unpublish.
 * - `GET /form-placements?ids=a,b`: how many pages each form is on, for the
 *   Forms list's Pages column, in one read.
 *
 * Both ask reading forms. Without the page builder, or with one that cannot
 * say, each answers `available: false`, and the admin draws nothing.
 *
 * @module routes/form-placements
 */
import {
  type PluginRoute,
  type PluginRouteContext,
  respondDoc,
} from "@nextlyhq/plugin-sdk";
import type { FormAccess } from "@nextlyhq/plugin-sdk/blocks";

import { FORMS_PROVIDER_ID } from "../form-provider/provider";
import { placementService } from "../form-provider/register";
import type { ResolvedFormBuilderConfig } from "../types";

/** The most forms one count read names: a page of the Forms list. */
const MOST_IDS = 100;

/** `GET /forms/:id/placements`. */
async function readPlacements(ctx: PluginRouteContext): Promise<Response> {
  const service = placementService(ctx);
  if (service === undefined) return respondDoc({ available: false });
  const placements = await service.placementsOf(
    FORMS_PROVIDER_ID,
    ctx.params.id ?? "",
    { access: await askerOf(ctx) }
  );
  return respondDoc({ available: true, ...placements });
}

/**
 * Whom the placements are read as: the person, as the dispatcher resolves
 * them (their roles and verified claims, and an API key's own scope), so a
 * page's title is judged by the same read rules as their own admin reads.
 * A page they may not open is counted, not named. A call with no person
 * (an API key acting for nobody) names none.
 */
async function askerOf(ctx: PluginRouteContext): Promise<FormAccess> {
  if (ctx.user === null || ctx.user === undefined) return { as: "public" };
  const identity = await ctx.caller?.identity();
  const scope = identity?.authenticatedScope ?? ctx.authenticatedScope;
  return {
    as: "user",
    // The resolved identity's roles and claims, under the person's own id.
    user: { ...identity?.user, ...ctx.user },
    ...(scope === undefined ? {} : { authenticatedScope: scope }),
  };
}

/** The form ids a count read names, from its `ids` query. */
function idsOf(request: Request): string[] {
  const raw = new URL(request.url).searchParams.get("ids") ?? "";
  return [
    ...new Set(
      raw
        .split(",")
        .map(id => id.trim())
        .filter(id => id !== "")
    ),
  ].slice(0, MOST_IDS);
}

/** `GET /form-placements?ids=…`. */
async function readCounts(
  request: Request,
  ctx: PluginRouteContext
): Promise<Response> {
  const service = placementService(ctx);
  if (service === undefined) return respondDoc({ available: false });
  const counts = await service.countPlacements(
    FORMS_PROVIDER_ID,
    idsOf(request)
  );
  return respondDoc({
    available: true,
    counts: Object.fromEntries(counts),
  });
}

/** The placements routes, under the plugin's admin mount. */
export function formPlacementsRoutes(
  config: ResolvedFormBuilderConfig
): PluginRoute[] {
  const readForms: PluginRoute["requiredPermission"] = ({ collection }) =>
    collection(config.formOverrides.slug, "read");
  return [
    {
      method: "GET",
      path: "/forms/:id/placements",
      requiredPermission: readForms,
      handler: (_req, ctx) => readPlacements(ctx),
    },
    {
      method: "GET",
      path: "/form-placements",
      requiredPermission: readForms,
      handler: (req, ctx) => readCounts(req, ctx),
    },
  ];
}
