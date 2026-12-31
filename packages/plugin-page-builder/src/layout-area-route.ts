/**
 * The list of PUBLISHED components marked "Use as" for an area: what a page's
 * Header and Footer rows offer.
 *
 * Read as the caller, so the components collection's own read rules decide
 * which they see, bounded and sorted by title. Each component's picture is
 * drawn from the published definitions it reaches, sent only when the rows
 * ask for its pictures, under the renderer's own bounds.
 *
 * @module layout-area-route
 */
import {
  DEFAULT_LIMITS,
  regionDocument,
  type DocumentLimits,
} from "@nextlyhq/blocks-engine";
import type {
  PluginRouteContext,
  PluginRoutePermissionScope,
} from "@nextlyhq/plugin-sdk";
import { z } from "nextly/zod";

import { LAYOUT_AREAS, type LayoutArea } from "./collections/areas";
import { COMPONENTS_SLUG } from "./collections/components";
import type { DefaultLayoutDirectApi } from "./default-layout/store";
import { entryOf } from "./entry-reads";
import {
  AREA_COMPONENTS_AREA_PARAM,
  AREA_COMPONENTS_LOCALE_PARAM,
  AREA_COMPONENTS_PICTURES_PARAM,
  AREA_COMPONENTS_ROUTE_PATH,
  MAX_AREA_COMPONENTS,
  type AreaComponent,
  type AreaComponentsResponse,
} from "./layout-area-contract";
import { LAYOUT_LOCALE_MAX } from "./layout-choices-contract";
import {
  DEFAULT_COMPONENT_STORE,
  readingAsUser,
  type ComponentStore,
} from "./library-route";
import { publishedDefinitionsOf } from "./published-definitions";
import { parseRouteQuery } from "./route-query";

/** What the read takes; `area` is required, the rest optional. */
const AreaComponentsQuery = z.object({
  [AREA_COMPONENTS_AREA_PARAM]: z.enum(LAYOUT_AREAS),
  [AREA_COMPONENTS_LOCALE_PARAM]: z
    .string()
    .trim()
    .max(LAYOUT_LOCALE_MAX)
    .optional()
    .transform(value => (value === "" ? undefined : value)),
  // "1" or nothing: the one value the admin sends.
  [AREA_COMPONENTS_PICTURES_PARAM]: z.literal("1").optional(),
});

/** What the list reads with: the Direct API's `find`, as the caller. */
export type AreaComponentsDirectApi = Pick<DefaultLayoutDirectApi, "find">;

/** What the list is asked. */
export interface AreaComponentsRequest {
  readonly area: LayoutArea;
  readonly locale: string | undefined;
  readonly pictures: boolean;
  readonly store: ComponentStore;
  readonly limits: DocumentLimits;
}

/**
 * The published components marked for `area`, as the caller reads them,
 * with, when asked, each one's picture.
 */
export async function readAreaComponents(
  ctx: Pick<PluginRouteContext, "caller" | "self">,
  nextly: AreaComponentsDirectApi,
  request: AreaComponentsRequest
): Promise<AreaComponentsResponse> {
  const collection =
    request.store.collection ??
    ctx.self.collections[COMPONENTS_SLUG] ??
    COMPONENTS_SLUG;
  const asUser = await readingAsUser(ctx);
  const inLocale =
    request.locale === undefined ? {} : { locale: request.locale };
  const found = await nextly.find({
    collection,
    ...asUser,
    ...inLocale,
    where: { area: { equals: request.area } },
    // Published only: a page naming a component no visitor can see would
    // draw nothing in that part.
    status: "published",
    sort: "title",
    limit: MAX_AREA_COMPONENTS,
    depth: 0,
    // The list shows names only; a picture's definitions are read apart,
    // and only when asked, so the documents themselves are not read here.
    select: { id: true, title: true },
  });
  const items = found.items
    .map(row => entryOf(row, "title"))
    .filter((item): item is AreaComponent => item !== undefined);
  const definitions = request.pictures
    ? await publishedDefinitionsOf(
        nextly,
        { collection, field: request.store.field, locale: request.locale },
        // Each picture drawn as the canvas draws the area: one instance.
        items.map(item =>
          regionDocument([{ area: request.area, componentId: item.id }])
        ),
        { reading: asUser, limits: request.limits }
      )
    : {};
  return {
    items,
    meta: {
      area: request.area,
      more: found.meta.hasNext === true,
      definitions,
    },
  };
}

/** The read, as the plugin declares it. */
interface AreaComponentsRoute {
  method: "GET";
  path: string;
  requiredPermission: (scope: PluginRoutePermissionScope) => string;
  handler: (req: Request, ctx: PluginRouteContext) => Promise<Response>;
}

/** The route's declaration: it needs `read` on components, as resolved. */
export function areaComponentsRoute(
  store: ComponentStore = DEFAULT_COMPONENT_STORE,
  limits: () => DocumentLimits = () => DEFAULT_LIMITS
): AreaComponentsRoute {
  return {
    method: "GET",
    path: AREA_COMPONENTS_ROUTE_PATH,
    requiredPermission: ({ collection }) => collection(COMPONENTS_SLUG, "read"),
    handler: async (req, ctx) => {
      const query = parseRouteQuery(
        req.url,
        [
          AREA_COMPONENTS_AREA_PARAM,
          AREA_COMPONENTS_LOCALE_PARAM,
          AREA_COMPONENTS_PICTURES_PARAM,
        ],
        AreaComponentsQuery,
        "area components route"
      );
      const { getCachedNextly } = await import("@nextlyhq/plugin-sdk");
      return Response.json(
        await readAreaComponents(ctx, await getCachedNextly(), {
          area: query[AREA_COMPONENTS_AREA_PARAM],
          locale: query[AREA_COMPONENTS_LOCALE_PARAM],
          pictures: query[AREA_COMPONENTS_PICTURES_PARAM] === "1",
          store,
          limits: limits(),
        })
      );
    },
  };
}
