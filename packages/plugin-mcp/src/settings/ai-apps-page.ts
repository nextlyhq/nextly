/**
 * What Settings › AI › AI apps is drawn from:
 *
 *   GET /ai-apps-page   whether AI apps can sign in, the endpoint's address,
 *                       what AI apps may do now, and how many are connected
 *
 * Any signed-in person with a role reads it, as they may open the page, and it
 * changes nothing. Someone who doesn't manage AI access is told the number of
 * their own connections alone. No answer names an app or a person.
 *
 * It is there on a site without sign-in too, where it reads none of the
 * plugin's tables, since such a site has none.
 *
 * @module settings/ai-apps-page
 */
import {
  NextlyError,
  respondData,
  type PluginRoute,
  type PluginRouteContext,
} from "@nextlyhq/plugin-sdk";
import { eq } from "@nextlyhq/plugin-sdk/db";

import {
  AI_APPS_ROUTE,
  type AiAppsFacts,
  type AppsMay,
} from "../admin/contract";
import { countingAt } from "../connections/recorder";
import { allOf } from "../oauth/registry";
import { personAsking } from "../oauth/route-help";
import { connectState, mayConnect } from "../oauth/sign-in/access";
import { signInAddress, type SignInAddress } from "../oauth/sign-in/address";
import type { SignInServing } from "../oauth/sign-in/serving";
import { connections } from "../schema/tables";
import { servedToolNames } from "../tools/served";
import { toolsDo } from "../tools/what-they-do";

/** What AI apps may do at most, in the page's own terms. */
async function appsMay(
  ctx: PluginRouteContext,
  serving: SignInServing
): Promise<AppsMay> {
  const state = await connectState(ctx, serving.parts.aiAccess);
  if (state.open) return state.highestLevel;
  return state.reason === "off" ? "nothing" : state.reason;
}

/**
 * The endpoint at the site's configured address, for apps that bring a key. A
 * request's own address is never taken for it: it can be a preview's, or one
 * the site only answers on besides. Held to what sign-in holds its address to,
 * since a key sent over plain http can be read on the way as a token can.
 */
function addressForKeys(doorPath: string): SignInAddress | null {
  // Read as `transport/allowed-hosts.ts` reads it.
  const configured = process.env.NEXT_PUBLIC_APP_URL?.trim() ?? "";
  if (!URL.canParse(configured)) return null;
  return signInAddress(new URL(doorPath, configured).href);
}

/** The address to give an app, or null for one the endpoint doesn't answer on. */
function shownAddress(
  address: SignInAddress | null,
  allowedHosts: readonly string[]
): string | null {
  if (address === null) return null;
  const { hostname } = new URL(address.resource);
  return allowedHosts.includes(hostname) ? address.resource : null;
}

/** How many connections the person may be told of, or null where unread. */
async function connected(
  ctx: PluginRouteContext,
  userId: string | null
): Promise<number | null> {
  const { db } = ctx;
  const counting = countingAt(db, new Date());
  try {
    return await db
      .select(connections)
      .where(
        userId === null
          ? counting
          : allOf(eq(db.table(connections).userId, userId), counting)
      )
      .count();
  } catch (error) {
    ctx.logger.warn("The connections of AI apps can't be counted", {
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

/**
 * The page's route. Sign-in is on where core lends the plugin its passes,
 * which it does only for a site that lists the plugin. `doorPath` is where the
 * endpoint answers, from the site's root.
 */
export function aiAppsPageRoute(
  serving: SignInServing,
  doorPath: string
): PluginRoute {
  return {
    method: "GET",
    path: AI_APPS_ROUTE,
    // The handler asks for a role, which no one permission stands for.
    checksAccess: true,
    noStore: true,
    handler: async (request, ctx) => {
      const userId = personAsking(ctx, "see how AI apps connect");
      const roles = (await ctx.caller?.identity())?.user.roles ?? [];
      if (roles.length === 0) {
        throw NextlyError.forbidden({
          logContext: { reason: "mcp-ai-apps-page-without-a-role" },
        });
      }
      const { parts, allowedHosts } = serving;
      const manages = (await ctx.caller?.can("manage", "ai-access")) === true;
      const may = await appsMay(ctx, serving);
      const tools = toolsDo(servedToolNames(ctx));
      if (ctx.auth.aiAppPasses === undefined) {
        return respondData({
          signIn: "off",
          manages,
          address: shownAddress(addressForKeys(doorPath), allowedHosts),
          may,
          tools,
        } satisfies AiAppsFacts);
      }
      return respondData({
        signIn: "on",
        manages,
        address: shownAddress(serving.address(), allowedHosts),
        may,
        tools,
        mayConnect: await mayConnect(ctx, request, parts.mayConnect),
        connected: await connected(ctx, manages ? null : userId),
      } satisfies AiAppsFacts);
    },
  };
}
