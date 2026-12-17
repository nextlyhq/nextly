/**
 * `POST` and `GET /components/:id/delete`: Delete component, as routes.
 *
 * The calls and their answers are `contract.ts`'s; the steps are `job.ts`'s.
 *
 * ## Who may call them
 *
 * The routes admit a signed-in caller who may read the component store.
 * Before a delete starts, and before each step of it, core's own delete gate
 * is asked whether they may delete THIS component (`mayDeleteEntry`), a rule
 * over the row included, with no hook run; refused, nothing is deleted. A
 * dry run changes nothing, and says what the gate answered, so the dialog
 * can say so beside where the component is used.
 *
 * Where it is used is read as the system, since a page a person can't read
 * still draws the component; what they are told is named as them
 * (`hosts.ts`).
 *
 * @module component-delete/route
 */
import { PAGE_PARTS, type PagePart } from "@nextlyhq/blocks-engine";
import {
  getCachedNextly,
  mayDeleteEntry,
  NextlyError,
  respondMutation,
  type PluginRouteContext,
  type PluginRoutePermissionScope,
} from "@nextlyhq/plugin-sdk";
import { z } from "nextly/zod";

import { COMPONENTS_SLUG } from "../collections/components";
import { PAGES_SLUG } from "../collections/pages";
import {
  readPageLayoutRows,
  type PageLayoutRow,
} from "../component-page-reach";
import { storeOf } from "../composition-route-kit";
import { readingAsUser, type ComponentStore } from "../library-route";
import type { UsageCount } from "../usage-count";

import { COMPONENT_DELETE_ROUTE_PATH } from "./contract";
import {
  componentDeleteProgress,
  planComponentDelete,
  stepComponentDelete,
  type ComponentDeleteDeps,
} from "./job";
import type { PartPages } from "./judge";

/**
 * The request body: a dry run, which may say where its next slice starts, or
 * a step of the delete, which says nothing more. Unknown keys are refused
 * rather than dropped: a typo of `dryRun` silently ignored would start the
 * delete the caller meant to preview, and a cursor sent with a step would be
 * one the step never reads.
 */
const DeleteBody = z.union([
  z.strictObject({
    dryRun: z.literal(true),
    // Where the next slice starts, as the last one answered it. An opaque
    // cursor, bounded as the run row stores one.
    after: z.string().min(1).max(1024).optional(),
  }),
  z.strictObject({ dryRun: z.literal(false).optional() }),
]);

/** The body, parsed at the boundary; an empty body is `{}`. */
async function readBody(req: Request): Promise<z.infer<typeof DeleteBody>> {
  const text = await req.text();
  let raw: unknown;
  try {
    raw = text.trim() === "" ? {} : (JSON.parse(text) as unknown);
  } catch {
    raw = undefined;
  }
  const parsed = DeleteBody.safeParse(raw);
  if (parsed.success) return parsed.data;
  throw NextlyError.validation({
    errors: [
      {
        path: "body",
        code: "INVALID_TYPE",
        message: "The request is not a Delete component request.",
      },
    ],
  });
}

/** What the routes are built with: the installed plugin's parts, per call. */
export interface ComponentDeleteRouteSetup {
  /** Where components are stored, when the host keeps them itself. */
  readonly store?: ComponentStore;
  /** The job's parts that come from the installed plugin. */
  readonly install: () => Pick<ComponentDeleteDeps, "rewrite" | "runs">;
  /**
   * How many pages a component reaches, as the component lists count it;
   * absent, a dry run answers no page count.
   */
  readonly pageReach?: (
    ctx: PluginRouteContext
  ) => (componentId: string) => Promise<UsageCount>;
}

/**
 * The stored pages that chose the component as their own header or footer,
 * read as the system: every page's main row, drafts included, one read per
 * part. A page that switched the part off (`noHeader`, `noFooter`) draws no
 * component there, whatever its field still names.
 */
export async function pagesChoosingPart(
  nextly: Parameters<typeof readPageLayoutRows>[0],
  pagesCollection: string,
  componentId: string
): Promise<PartPages> {
  const reads = await Promise.all(
    PAGE_PARTS.map(async part => ({
      part,
      read: await readPageLayoutRows(nextly, pagesCollection, {
        naming: [componentId],
        field: part,
      }),
    }))
  );
  const ids = new Set<string>();
  for (const { part, read } of reads) {
    for (const page of read.pages) {
      if (choosesIt(page, part, componentId)) ids.add(page.id);
    }
  }
  return { ids: [...ids], complete: reads.every(({ read }) => read.complete) };
}

/** Whether a page draws `componentId` for `part` by its own choice. */
function choosesIt(
  page: PageLayoutRow,
  part: PagePart,
  componentId: string
): boolean {
  const off = part === "header" ? page.noHeader : page.noFooter;
  return page[part] === componentId && off !== true;
}

/** The job's dependencies for one request. */
async function depsFor(
  setup: ComponentDeleteRouteSetup,
  ctx: PluginRouteContext
): Promise<ComponentDeleteDeps> {
  const caller = ctx.caller;
  if (ctx.user === null || caller === null) {
    throw NextlyError.forbidden({
      logContext: { reason: "component-delete-needs-a-person" },
    });
  }
  const components = storeOf(ctx, setup).collection;
  const componentId = ctx.params.id ?? "";
  const nextly = await getCachedNextly();
  const asPerson = await readingAsUser(ctx);
  const pagesCollection = ctx.self.collections[PAGES_SLUG] ?? PAGES_SLUG;
  const reach = setup.pageReach?.(ctx);
  return {
    ...setup.install(),
    componentId,
    components,
    caller: ctx,
    nextly,
    asPerson,
    mayReadSingle: slug => caller.can("read", slug),
    pagesCollection,
    partPages: () => pagesChoosingPart(nextly, pagesCollection, componentId),
    ...(reach === undefined ? {} : { pageReach: () => reach(componentId) }),
    // Core's own delete gate for this component's row, asked without
    // deleting it or running a hook.
    mayDeleteIt: async () =>
      mayDeleteEntry(await caller.identity(), {
        collection: components,
        id: componentId,
      }),
    now: () => new Date(),
  };
}

/** The route declarations. */
export function componentDeleteRoutes(setup: ComponentDeleteRouteSetup): {
  method: "POST" | "GET";
  path: string;
  requiredPermission: (scope: PluginRoutePermissionScope) => string;
  handler: (req: Request, ctx: PluginRouteContext) => Promise<Response>;
}[] {
  const readComponents = ({ collection }: PluginRoutePermissionScope) =>
    setup.store?.collection === undefined
      ? collection(COMPONENTS_SLUG, "read")
      : `read-${setup.store.collection}`;
  return [
    {
      method: "POST",
      path: COMPONENT_DELETE_ROUTE_PATH,
      requiredPermission: readComponents,
      handler: async (req, ctx) => {
        const body = await readBody(req);
        const deps = await depsFor(setup, ctx);
        const answer =
          body.dryRun === true
            ? await planComponentDelete(
                deps,
                "after" in body ? (body.after ?? null) : null
              )
            : await stepComponentDelete(deps);
        return respondMutation(answer.message, answer.item);
      },
    },
    {
      method: "GET",
      path: COMPONENT_DELETE_ROUTE_PATH,
      requiredPermission: readComponents,
      handler: async (_req, ctx) => {
        const answer = await componentDeleteProgress(await depsFor(setup, ctx));
        return respondMutation(answer.message, answer.item);
      },
    },
  ];
}
