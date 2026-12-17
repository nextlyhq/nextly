/**
 * The two questions the template form asks before it offers a field for
 * change, each with its route: whether the caller may set or change a
 * template address (`GET /templates/routing`), and whether a saved template
 * may be pointed at another collection (`GET
 * /templates/collection-retarget`). Neither decides anything: the address
 * field's rules, the template action and the templates collection's guard do.
 *
 * @experimental Settles when collection templates ship.
 * @module templates/template-questions-routes
 */
import {
  getCachedNextly,
  mayWriteEntry,
  NextlyError,
  respondDoc,
  type PluginRouteContext,
} from "@nextlyhq/plugin-sdk";
import { z } from "nextly/zod";

import { TEMPLATE_COLLECTION_FIELD } from "../collections/templates";
import { readOrNull } from "../composition-route-kit";
import { readingAsUser } from "../library-route";
import { parseRouteQuery } from "../route-query";

import {
  TEMPLATE_COLLECTION_RETARGET_ROUTE_PATH,
  TEMPLATE_ROUTING_ROUTE_PATH,
  type TemplateCollectionRetarget,
  type TemplateRoutingAccess,
} from "./template-actions-contract";
import { retargetVerdict, type TemplateGuardSetup } from "./template-guard";
import {
  storedAddressOf,
  TEMPLATE_ADDRESS_FIELD,
  TEMPLATE_ROUTING_ASK,
} from "./template-routing";

/**
 * Whether the caller may set or change a template address. A `null` caller
 * cannot be anybody, so it may not.
 */
export async function readTemplateRoutingAccess(ctx: {
  readonly caller: {
    can(action: string, resource: string): Promise<boolean>;
  } | null;
}): Promise<TemplateRoutingAccess> {
  return {
    mayManageRouting:
      ctx.caller === null
        ? false
        : await ctx.caller.can(...TEMPLATE_ROUTING_ASK),
  };
}

/**
 * The routing question's route: what the template form asks before it offers
 * the address for editing. Authenticated, with no `requiredPermission`, since
 * the permission it reports on is the one asked about. It decides nothing:
 * the address field's rules and the template action do.
 */
export function templateRoutingRoute(): {
  method: "GET";
  siteWide: false;
  path: string;
  handler: (req: Request, ctx: PluginRouteContext) => Promise<Response>;
} {
  return {
    method: "GET",
    path: TEMPLATE_ROUTING_ROUTE_PATH,
    siteWide: false, // Acts on no site content; signing in is enough.
    handler: async (_req, ctx) =>
      Response.json(await readTemplateRoutingAccess(ctx)),
  };
}

/**
 * The retarget question's query: one template id, bounded as a query's ids
 * are elsewhere in the plugin. Stated as a type so the parser's result is one.
 */
const COLLECTION_RETARGET_QUERY: z.ZodType<
  { template: string },
  Record<string, string>
> = z.object({ template: z.string().trim().min(1).max(512) });

/** What the retarget question reads with, each read made as the caller. */
export interface TemplateRetargetReads {
  /** Template `id` as the caller may read it, with its working draft, or null. */
  readonly templateAsCaller: (
    id: string
  ) => Promise<Record<string, unknown> | null>;
  /** Whether the caller may change template `id`'s collection, by the update's own gates. */
  readonly mayChangeCollection: (id: string) => Promise<boolean>;
  /** Whether the caller may set or clear a template address. */
  readonly mayManageRouting: () => Promise<boolean>;
  /** The guard's own lookup of a collection, as the system. */
  readonly readCollection: TemplateGuardSetup["readCollection"];
}

/**
 * Whether saved template `id` may be pointed at another collection, by the
 * guard's own rule over the collection and address it stores. The collection
 * list leaves out what the caller may not read, so the template form cannot
 * tell an unreadable collection from a removed one, and asks this.
 *
 * It names a template, not a collection, so it says nothing of a collection
 * the caller could not already see on a template they may change: the row is
 * read as the caller, and their right to change its collection asked, before
 * the collection is looked up. One they may not read is not found; one they
 * may read but not change is forbidden.
 */
export async function readTemplateCollectionRetarget(
  id: string,
  reads: TemplateRetargetReads
): Promise<TemplateCollectionRetarget> {
  const row = await reads.templateAsCaller(id);
  const collection = row?.[TEMPLATE_COLLECTION_FIELD];
  // An own design draws no collection, so it has none to change.
  if (typeof collection !== "string" || collection === "") {
    throw NextlyError.notFound({
      logContext: { reason: "template-retarget-missing-template" },
    });
  }
  if (!(await reads.mayChangeCollection(id))) {
    throw NextlyError.forbidden({
      logContext: { route: TEMPLATE_COLLECTION_RETARGET_ROUTE_PATH },
    });
  }
  const verdict = await retargetVerdict(
    collection,
    storedAddressOf(row?.[TEMPLATE_ADDRESS_FIELD]),
    reads.readCollection
  );
  return verdict === "address-blocks"
    ? { retarget: verdict, mayClearAddress: await reads.mayManageRouting() }
    : { retarget: verdict };
}

/** The retarget question's reads for one request, as its caller. */
function retargetReadsOf(
  ctx: PluginRouteContext,
  guard: TemplateGuardSetup
): TemplateRetargetReads {
  const templates = guard.templatesCollection;
  const { caller } = ctx;
  return {
    templateAsCaller: async id =>
      recordOf(
        await readOrNull(async () =>
          (await getCachedNextly()).findByID({
            collection: templates,
            id,
            ...(await readingAsUser(ctx)),
            status: "all",
            // The form edits the working draft, so its stored collection
            // and address are the draft's.
            draft: true,
            depth: 0,
          })
        )
      ),
    // Core's own update gate for this row and the collection field's rule,
    // asked without writing; no person, no right.
    mayChangeCollection: async id =>
      ctx.user !== null &&
      caller !== null &&
      (await mayWriteEntry(await caller.identity(), {
        collection: templates,
        id,
        fields: [TEMPLATE_COLLECTION_FIELD],
      })),
    mayManageRouting: async () =>
      (await readTemplateRoutingAccess(ctx)).mayManageRouting,
    readCollection: guard.readCollection,
  };
}

/**
 * The retarget question's route: what the template form asks before it
 * offers a saved template's collection for change. Authenticated, with its
 * rights asked in the read above; the guard still judges the write.
 */
export function templateCollectionRetargetRoute(setup: {
  readonly guard: () => TemplateGuardSetup;
}): {
  method: "GET";
  checksAccess: true;
  path: string;
  noStore: true;
  handler: (req: Request, ctx: PluginRouteContext) => Promise<Response>;
} {
  return {
    method: "GET",
    path: TEMPLATE_COLLECTION_RETARGET_ROUTE_PATH,
    checksAccess: true, // The handler judges each caller.
    // A collection is added, renamed or removed, and an address cleared, at
    // any time.
    noStore: true,
    handler: async (req, ctx) => {
      const { template } = parseRouteQuery(
        req.url,
        ["template"],
        COLLECTION_RETARGET_QUERY,
        "template collection retarget route"
      );
      return respondDoc(
        await readTemplateCollectionRetarget(
          template,
          retargetReadsOf(ctx, setup.guard())
        )
      );
    },
  };
}

function recordOf(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : null;
}
