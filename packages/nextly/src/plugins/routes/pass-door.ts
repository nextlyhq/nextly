/**
 * A plugin route that takes AI apps' passes (`PluginRoute.acceptsPass`).
 *
 * Core checks the pass before anything of the plugin's runs, and hands the
 * handler an agent that asks the pass again for each thing it does
 * (`domains/agent-access/caller/ai-app-agent`). The option is in force only
 * where the site lists the plugin for passes and the plugin has an address for
 * its door: anywhere else the route is what it is without it.
 *
 * - **Which credential.** A signed token in the `Authorization` header is judged
 *   as a pass and as nothing else, whatever cookie comes with it, so it is never
 *   looked up as an API key. A request with any other header, or none, is
 *   authenticated as at every other route.
 * - **What a refusal says.** One 401 for every credential that isn't good, with
 *   the plugin's challenge, which tells an app where to sign in; and a 503
 *   while the site serves the app nothing for now, since the same token works
 *   again later. Why is for the server's log alone. No token is in either.
 *
 * A token in the address is never read: a request with one and no header
 * presents nothing.
 *
 * @module plugins/routes/pass-door
 * @experimental
 */
import type { CheckedAiAppPass } from "../../auth/cli-credentials/ai-app-passes";
import { readInThisContext } from "../../auth/read-in-this-context";
import type { AiAppAgent } from "../../domains/agent-access/caller/ai-app-agent";
import { NextlyError } from "../../errors/nextly-error";
import { isSignedToken, presentedApiKey } from "../../middleware/rest-callers";
import type { PluginContext } from "../plugin-context";

import type { RouteMatch } from "./route-registry";
import type { PluginRoutePassDoor } from "./route-types";

/** A door in force: what it declares, the address its passes name, and the passes. */
export interface OpenPassDoor {
  readonly door: PluginRoutePassDoor;
  readonly audience: string;
  readonly passes: NonNullable<PluginContext["auth"]["aiAppPasses"]>;
}

/** The door of a matched route, or `null` where it takes no pass on this site. */
export function openPassDoor(matched: RouteMatch): OpenPassDoor | null {
  const door = matched.route.acceptsPass;
  if (door === undefined) return null;
  // Lent only to a plugin the site lists: the boot's own verdict.
  const passes = matched.baseCtx.auth.aiAppPasses;
  if (passes === undefined) return null;
  const audience = door.audience();
  return audience === null ? null : { door, audience, passes };
}

/** The signed token a request presents, which the door judges as a pass. */
export function presentedPass(req: Request): string | null {
  const token = presentedApiKey(req);
  return token !== null && isSignedToken(token) ? token : null;
}

/** The refusals that end nothing: the same token works once they are over. */
const HOLDS: ReadonlySet<string> = new Set([
  "ai-access-off",
  "person-not-allowed",
]);

/**
 * The pass `token` stands for now, at `open`'s door.
 *
 * @throws `SERVICE_UNAVAILABLE` where the site serves it nothing for now, and
 *   `AUTH_REQUIRED` for any other token, neither saying why.
 */
async function standingPass(
  { door, audience, passes }: OpenPassDoor,
  ctx: PluginContext,
  token: string
): Promise<CheckedAiAppPass> {
  const checked = await passes.check(token, { audience });
  if (!checked.ok) {
    const logContext = { reason: `ai-app-pass-${checked.reason}` };
    throw HOLDS.has(checked.reason)
      ? NextlyError.serviceUnavailable({ logContext })
      : NextlyError.authRequired({ logContext });
  }
  if (!(await door.stands(ctx, checked.pass))) {
    throw NextlyError.authRequired({
      logContext: { reason: "ai-app-pass-connection-ended" },
    });
  }
  return checked.pass;
}

/** The app a request came from: its agent, and the request it may act in. */
export interface AppAtDoor {
  readonly agent: AiAppAgent;
  /**
   * Serve the request: the agent acts inside this and nowhere else, until the
   * answer has been read to its end. An answer may be sent before the work it
   * tells of is done, so that is when the request is over.
   */
  readonly serving: (serve: () => Promise<Response>) => Promise<Response>;
}

/**
 * The app that presents `token` at `open`'s door, once its pass is found to
 * stand.
 *
 * @throws what {@link standingPass} does
 */
export async function appAtDoor(
  open: OpenPassDoor,
  ctx: PluginContext,
  token: string
): Promise<AppAtDoor> {
  const ask = () => standingPass(open, ctx, token);
  const pass = await ask();
  // Loaded once a pass stands: it reaches the services a role is read through.
  const [{ aiAppAgent, finishAiApp, notForNow, servingAiApp }, { container }] =
    await Promise.all([
      import("../../domains/agent-access/caller/ai-app-agent"),
      import("../../di/container"),
    ]);
  const database = () => container.get<SiteDatabase>("adapter");
  const agent = aiAppAgent(pass, {
    ask,
    database: () => database().getDrizzle(),
    level: async () => {
      const read = ctx.auth.aiAccess;
      if (read === undefined) throw notForNow("ai-access-without-site");
      return (await read()).level;
    },
    account: async userId => {
      const [row] = await database().select("users", {
        columns: ["name", "email"],
        where: { and: [{ column: "id", op: "=", value: userId }] },
        limit: 1,
      });
      if (row === undefined) return null;
      return {
        name: typeof row.name === "string" ? row.name : null,
        email: typeof row.email === "string" ? row.email : "",
      };
    },
  });
  return {
    agent,
    serving: serve =>
      servingAiApp(agent, async () => {
        try {
          return readInThisContext(await serve(), () => finishAiApp(agent));
        } catch (error) {
          finishAiApp(agent);
          throw error;
        }
      }),
  };
}

/** What an agent reads of the site's database, as the adapter answers it. */
interface SiteDatabase {
  getDrizzle(): unknown;
  select(
    table: "users",
    options: {
      columns: string[];
      where: { and: { column: string; op: "="; value: string }[] };
      limit: number;
    }
  ): Promise<{ name: unknown; email: unknown }[]>;
}

/**
 * `response`, a 401 at `open`'s door, with the plugin's challenge: whether the
 * request presented nothing, or something that isn't good.
 */
export function withChallenge(
  response: Response,
  { door }: OpenPassDoor,
  req: Request
): Response {
  const headers = new Headers(response.headers);
  headers.set(
    "WWW-Authenticate",
    door.challenge(
      req.headers.get("authorization") === null ? "none" : "invalid"
    )
  );
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
