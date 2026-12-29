/**
 * What the routes about AI apps share: the signed-in person asking, the audit
 * writer, and the request's JSON body.
 *
 * @module oauth/route-help
 */
import {
  NextlyError,
  type PluginContext,
  type PluginRouteContext,
} from "@nextlyhq/plugin-sdk";

/**
 * The signed-in person asking, or a refusal for any other caller, saying what
 * only a person can do (`manage AI apps`). Asked before the request is read.
 */
export function personAsking(ctx: PluginRouteContext, doing: string): string {
  if (ctx.caller?.authMethod !== "session" || ctx.user === null) {
    throw NextlyError.personOnly({
      doing,
      logContext: { reason: "mcp-apps-not-a-person" },
    });
  }
  return String(ctx.user.id);
}

/**
 * The audit writer, found before anything changes, so a core that lends none
 * refuses the change rather than make it unrecorded. Writing never throws:
 * core logs a row it could not store, and the change it records stands.
 */
export function auditOf(
  ctx: PluginRouteContext
): NonNullable<PluginContext["audit"]> {
  if (ctx.audit === undefined) {
    throw NextlyError.internal({
      logContext: { reason: "mcp-apps-audit-missing" },
    });
  }
  return ctx.audit;
}

/** The request's JSON body, or a refusal naming it. */
export async function jsonBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw NextlyError.validation({
      errors: [
        { path: "", code: "INVALID_JSON", message: "The body must be JSON." },
      ],
    });
  }
}
