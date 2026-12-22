import {
  NextlyError,
  respondMutation,
  type PluginAuditKindDeclaration,
  type PluginRoute,
} from "@nextlyhq/plugin-sdk";
import { z } from "zod";

import { changeBy, jsonBody, MANAGE_AI_SETTINGS } from "../keys/routes";
import { TASK_NAME } from "../task-name";

import { clearSite, clearTask } from "./store";

/**
 * The activity-log kind a clear writes: who cleared, through which door,
 * whether one task's answers or the whole site's, and how many went. Never
 * what any answer said.
 */
export const CACHE_CLEARED_AUDIT_KIND: PluginAuditKindDeclaration = {
  kind: "nextlyhq-plugin-ai.cache-cleared",
  type: "settings",
  label: "AI cache cleared",
  metadataKeys: ["scope", "taskOwner", "taskName", "entries", "via"],
};

/**
 * What a clear is asked with: a task by its owner and name, or nothing for
 * the whole site. In the body, not the path, as an owner's name has a slash
 * in it (`@acme/plugin-seo`).
 */
const BODY = z.strictObject({
  task: z
    .strictObject({
      owner: z.string().min(1).max(214),
      name: TASK_NAME,
    })
    .optional(),
});

/**
 * The cache's route, asking for "Manage AI settings" in the route itself:
 *
 * - `POST /cache/clear`: with `{ "task": { "owner", "name" } }`, removes
 *   every answer kept for that task, and no other task's, even one of the
 *   same name from another owner; with `{}`, every answer the site keeps.
 *   Answers how many were removed.
 */
export function cacheRoutes(): PluginRoute[] {
  return [
    {
      method: "POST",
      path: "/cache/clear",
      requiredPermission: MANAGE_AI_SETTINGS,
      handler: async (req, ctx) => {
        const body = BODY.safeParse(await jsonBody(req));
        if (!body.success) {
          throw NextlyError.invalidInput({
            message:
              'Send { "task": { "owner": "...", "name": "..." } } to clear one task\'s kept AI answers, or {} to clear them all.',
            logContext: { reason: "ai-cache-clear-invalid" },
          });
        }
        const task = body.data.task;
        const entries =
          task === undefined
            ? await clearSite(ctx.db)
            : await clearTask(ctx.db, task.owner, task.name);
        const by = changeBy(ctx, req);
        await ctx.audit?.write({
          kind: CACHE_CLEARED_AUDIT_KIND.kind,
          actorUserId: by.actorUserId,
          ...(by.request === undefined ? {} : { request: by.request }),
          metadata: {
            scope: task === undefined ? "site" : "task",
            ...(task === undefined
              ? {}
              : { taskOwner: task.owner, taskName: task.name }),
            entries,
            via: by.via,
          },
        });
        return respondMutation(
          task === undefined
            ? "Every kept AI answer is cleared."
            : "The task's kept AI answers are cleared.",
          { entries }
        );
      },
    },
  ];
}
