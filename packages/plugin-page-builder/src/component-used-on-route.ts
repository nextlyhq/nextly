/**
 * `GET /components/used-on?ids=…`: how many pages use each component on one
 * page of the Components list, for its "Used on" column.
 *
 * ## What it counts
 *
 * The pages a change to the component reaches, by the rule the banner over
 * the component's own view counts with (`componentPageReach`): placed on them,
 * inside another component they place, or drawn as their header or footer,
 * the site's default included. One question, one count: the list and the
 * banner cannot disagree.
 *
 * ## As whom
 *
 * Gated on reading the component store, the permission the list itself asks.
 * The caller's own read of the components asked about comes FIRST: the count
 * reads the usage index and the pages as the system, so a component the
 * caller may not read is never counted, and its id gets no answer. Pages the
 * caller may not read are counted without being named, as the banner's are.
 *
 * ## How much it reads
 *
 * At most one list page of components (`USED_ON_MAX_IDS`), counted one after
 * another: each count is bounded by its own reads and says when it stopped
 * (`floor`). A count that fails leaves that component out of the answer
 * rather than failing the others.
 *
 * @module component-used-on-route
 */
import {
  NextlyError,
  type PluginRouteContext,
  type PluginRoutePermissionScope,
} from "@nextlyhq/plugin-sdk";
import { requireNextly } from "nextly/runtime";
import { z } from "nextly/zod";

import { COMPONENTS_SLUG } from "./collections/components";
import {
  COMPONENT_USED_ON_ROUTE_PATH,
  USED_ON_IDS_PARAM,
  USED_ON_MAX_IDS,
  type ComponentUsedOnResponse,
} from "./library-lists-contract";
import {
  componentReadPermission,
  readingAsUser,
  type ComponentStore,
} from "./library-route";
import type { UsageCount } from "./usage-count";

/** What answering needs, injected so a test can supply each part. */
export interface ComponentsUsedOnSources {
  /** Which of `ids` the caller may read, as the caller. */
  readonly readable: (ids: readonly string[]) => Promise<ReadonlySet<string>>;
  /** How many pages a change to one component reaches, as the system. */
  readonly countPages: (id: string) => Promise<UsageCount>;
}

/**
 * Each of `ids` the caller may read, with the pages using it. The caller's
 * read comes first, and only what it answered is counted.
 */
export async function readComponentsUsedOn(
  ids: readonly string[],
  sources: ComponentsUsedOnSources
): Promise<ComponentUsedOnResponse> {
  const readable = await sources.readable(ids);
  const answer: Record<string, { pages: number; floor: boolean }> = {};
  for (const id of ids) {
    if (!readable.has(id)) continue;
    let counted: UsageCount;
    try {
      counted = await sources.countPages(id);
    } catch {
      // Said as nothing rather than as a number nobody counted.
      continue;
    }
    answer[id] = { pages: counted.documents, floor: !counted.complete };
  }
  return answer;
}

/** One component id, as the list's rows carry them. */
const ID = z.string().trim().min(1).max(256);

/**
 * The ids the query names, each once and in the order asked, parsed at the
 * boundary: at least one, at most a list page of them.
 */
export function usedOnIds(url: string): string[] {
  const raw = new URL(url).searchParams.get(USED_ON_IDS_PARAM) ?? "";
  const parsed = z
    .array(ID)
    .min(1)
    .max(USED_ON_MAX_IDS)
    .safeParse([...new Set(raw.split(",").map(id => id.trim()))]);
  if (!parsed.success) {
    throw NextlyError.validation({
      errors: [
        {
          path: USED_ON_IDS_PARAM,
          code: "INVALID",
          message: `Name between 1 and ${String(USED_ON_MAX_IDS)} components with ?${USED_ON_IDS_PARAM}=, separated by commas.`,
        },
      ],
    });
  }
  return parsed.data;
}

/**
 * Which of `ids` name a component of `slug` the caller may read, in any
 * state, drafts included as the list shows them: the caller's own read, which
 * the system's counts and the site's defaults are answered after.
 */
export function readableBy(
  ctx: Pick<PluginRouteContext, "caller">,
  slug: string
): (ids: readonly string[]) => Promise<ReadonlySet<string>> {
  return async ids => {
    const found = await requireNextly().find({
      collection: slug,
      where: { id: { in: [...new Set(ids)] } },
      ...(await readingAsUser(ctx)),
      status: "all",
      limit: ids.length,
      depth: 0,
      select: { id: true },
    });
    const readable = new Set<string>();
    for (const row of found.items as readonly unknown[]) {
      const id =
        typeof row === "object" && row !== null && "id" in row
          ? row.id
          : undefined;
      if (typeof id === "string" && id !== "") readable.add(id);
    }
    return readable;
  };
}

/** The route declaration, gated on reading the component store. */
export function componentUsedOnRoute(args: {
  readonly store: ComponentStore;
  readonly countPages: (
    ctx: PluginRouteContext
  ) => (id: string) => Promise<UsageCount>;
}): {
  method: "GET";
  path: string;
  requiredPermission: (scope: PluginRoutePermissionScope) => string;
  handler: (req: Request, ctx: PluginRouteContext) => Promise<Response>;
} {
  return {
    method: "GET",
    path: COMPONENT_USED_ON_ROUTE_PATH,
    requiredPermission: componentReadPermission(args.store),
    handler: async (req, ctx) => {
      const ids = usedOnIds(req.url);
      const slug =
        args.store.collection ??
        ctx.self.collections[COMPONENTS_SLUG] ??
        COMPONENTS_SLUG;
      return Response.json(
        await readComponentsUsedOn(ids, {
          readable: readableBy(ctx, slug),
          countPages: args.countPages(ctx),
        })
      );
    },
  };
}
