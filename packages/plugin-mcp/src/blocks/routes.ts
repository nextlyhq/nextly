/**
 * Blocking an AI app, so that nobody can connect it to this site:
 *
 *   GET    <path>/blocked-apps       the blocked apps, newest first
 *   POST   <path>/blocked-apps       block one: `{ clientId }`
 *   DELETE <path>/blocked-apps/:id   unblock one
 *
 * Each asks `manage-ai-access` and takes only a signed-in person, as the apps
 * added by hand do (`oauth/apps-by-hand.ts`), and each change is on the audit
 * log with who made it.
 *
 * The block is written first and the app's connections ended after it, so no
 * connection is made behind it: one being made finds the block once its pass
 * stands (`sign-in/grant.ts`), or was recorded before it and is ended here.
 * What the app wrote stays. Unblocking lets people connect the app again, and
 * brings no old connection back.
 *
 * @module blocks/routes
 */
import {
  NextlyError,
  respondMutation,
  type PluginAuditDeclaration,
  type PluginRoute,
  type PluginRouteContext,
} from "@nextlyhq/plugin-sdk";
import { z } from "zod";

import { CLIENT_AUDIT_KEYS, clientFacts } from "../oauth/audit-facts";
import { MAX_CLIENT_ID_LENGTH } from "../oauth/limits";
import {
  auditOf,
  jsonBody,
  MANAGE_AI_ACCESS,
  MANAGING,
  pageAsked,
  personAsking,
  respondPage,
} from "../oauth/route-help";
import { endConnection, type SignInServing } from "../oauth/sign-in/serving";

import {
  addDisconnected,
  blockApp,
  blockById,
  liftBlock,
  listBlockedApps,
} from "./blocked-apps";

/** The audit kinds the routes write. */
const AUDIT_KINDS = {
  blocked: "nextlyhq-plugin-mcp.ai-app.blocked",
  unblocked: "nextlyhq-plugin-mcp.ai-app.unblocked",
} as const;

/** The audit kinds, as `contributes.audit` declares them. */
export const BLOCKS_AUDIT: PluginAuditDeclaration = {
  kinds: [
    {
      kind: AUDIT_KINDS.blocked,
      type: "agents",
      label: "AI app blocked",
      metadataKeys: [...CLIENT_AUDIT_KEYS],
    },
    {
      kind: AUDIT_KINDS.unblocked,
      type: "agents",
      label: "AI app unblocked",
      metadataKeys: [...CLIENT_AUDIT_KEYS],
    },
  ],
};

/** The body blocking an app takes. */
const BLOCK_BODY = z.strictObject({
  clientId: z.string().min(1).max(MAX_CLIENT_ID_LENGTH),
});

/** A block's id as the path names it; anything else is no block. */
const BLOCK_ID = z.string().min(1).max(36);

/**
 * End every connection of the app that can be ended: one that can't doesn't
 * keep the rest. Answers how many people lost one by this call, and how many
 * are left.
 */
async function endAll(
  ctx: PluginRouteContext,
  serving: SignInServing,
  clientId: string
): Promise<{ people: number; left: number }> {
  const people = new Set<string>();
  let left = 0;
  const standing = await serving.parts.recorder.connectionsOf(ctx, clientId);
  for (const { connectionId, userId } of standing) {
    try {
      // Another block of the app may be ending the same ones: each counts once.
      if (await endConnection(ctx, serving, connectionId)) people.add(userId);
    } catch (error) {
      left += 1;
      ctx.logger.error("A blocked AI app's connection can't be ended", {
        reason: "mcp-block-end-failed",
        connectionId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return { people: people.size, left };
}

/** The routes, under the MCP endpoint's `path`, where apps can sign in. */
export function blockedAppsRoutes(
  path: string,
  serving: SignInServing
): PluginRoute[] {
  const base = `${path}/blocked-apps`;
  const shared = {
    mount: "root" as const,
    requiredPermission: MANAGE_AI_ACCESS,
    noStore: true,
  };
  return [
    {
      ...shared,
      method: "GET",
      path: base,
      handler: async (request, ctx) => {
        personAsking(ctx, MANAGING);
        const page = pageAsked(request);
        return respondPage(await listBlockedApps(ctx.db, page), page);
      },
    },
    {
      ...shared,
      method: "POST",
      path: base,
      csrf: true,
      handler: async (request, ctx) => {
        const actorUserId = personAsking(ctx, MANAGING);
        const audit = auditOf(ctx);
        const body = BLOCK_BODY.safeParse(await jsonBody(request));
        if (!body.success) {
          throw NextlyError.validation({
            errors: [
              {
                path: "clientId",
                code: "INVALID_INPUT",
                message: "Send the app's client ID, and nothing else.",
              },
            ],
          });
        }
        const { clientId } = body.data;
        const blocked = await blockApp(ctx, clientId, actorUserId);
        if (blocked === null) throw NextlyError.notFound();
        const { app, created } = blocked;
        // Recorded as soon as it is so, whatever ending its connections comes
        // to: asking again finds it blocked already and records nothing.
        if (created) {
          await audit.write({
            kind: AUDIT_KINDS.blocked,
            actorUserId,
            request,
            metadata: clientFacts(app),
          });
        }
        const { people, left } = await endAll(ctx, serving, clientId);
        if (people > 0) await addDisconnected(ctx.db, app.id, people);
        return respondMutation(
          left === 0
            ? "The app is blocked."
            : "The app is blocked, but not every connection could be ended. Block it again to end the rest.",
          {
            ...app,
            peopleDisconnected: app.peopleDisconnected + people,
            connectionsLeft: left,
          },
          { status: created ? 201 : 200 }
        );
      },
    },
    {
      ...shared,
      method: "DELETE",
      path: `${base}/:id`,
      csrf: true,
      handler: async (request, ctx) => {
        const actorUserId = personAsking(ctx, MANAGING);
        const audit = auditOf(ctx);
        const id = BLOCK_ID.safeParse(ctx.params.id);
        const app = id.success ? await blockById(ctx.db, id.data) : null;
        if (app === null) throw NextlyError.notFound();
        // One that blocking couldn't end would work again without the block.
        const { left } = await endAll(ctx, serving, app.clientId);
        if (left > 0) {
          throw NextlyError.conflict({
            message:
              "The app stays blocked: not every connection it had could be ended. Try again in a few minutes.",
            logContext: { reason: "mcp-unblock-connections-left" },
          });
        }
        if (!(await liftBlock(ctx.db, app.id))) throw NextlyError.notFound();
        await audit.write({
          kind: AUDIT_KINDS.unblocked,
          actorUserId,
          request,
          metadata: clientFacts(app),
        });
        return respondMutation("The app is unblocked.", { id: app.id });
      },
    },
  ];
}
