/**
 * What the routes about AI apps share: the signed-in person asking, the audit
 * writer, the request's JSON body, and a list's page.
 *
 * @module oauth/route-help
 */
import {
  NextlyError,
  respondList,
  type PluginContext,
  type PluginRouteContext,
} from "@nextlyhq/plugin-sdk";
import { z } from "zod";

/** The permission the routes that manage AI apps ask, as core stores it. */
export const MANAGE_AI_ACCESS = "manage-ai-access";

/** What only a signed-in person can do there, as a refusal says it. */
export const MANAGING = "manage AI apps";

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

/** A page of a list, counted from 1. */
export interface Page {
  readonly page: number;
  readonly limit: number;
}

/** A list's query, as the admin sends it. */
const LIST_QUERY = z.strictObject({
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

/** The page a list's request asks for, or a refusal naming what is wrong. */
export function pageAsked(request: Request): Page {
  const query = LIST_QUERY.safeParse(
    Object.fromEntries(new URL(request.url).searchParams)
  );
  if (query.success) return query.data;
  throw NextlyError.validation({
    errors: query.error.issues.map(issue => ({
      path: issue.path.join("."),
      code: "INVALID_QUERY",
      message: "The page and limit must be whole numbers in range.",
    })),
  });
}

/** Answer a list with one page of it. */
export function respondPage<T>(
  { items, total }: { items: T[]; total: number },
  { page, limit }: Page
): Response {
  const totalPages = Math.ceil(total / limit);
  return respondList(items, {
    total,
    page,
    limit,
    totalPages,
    hasNext: page < totalPages,
    hasPrev: page > 1,
  });
}
