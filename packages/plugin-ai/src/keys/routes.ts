import {
  NextlyError,
  respondMutation,
  type PluginRoute,
  type PluginRouteContext,
} from "@nextlyhq/plugin-sdk";
import { z } from "zod";

import type { ResolvedOptions } from "../options";
import { AI_PERMISSION_REFS } from "../permissions";
import type { SettingsChangeBy } from "../settings/activity";

import { sealedValuesOf } from "./sealing";
import { createKeyStore, type KeyStore } from "./store";

/**
 * The permission every AI settings route asks for, spelled as core stores
 * it (`manage-ai-settings`), from the reference the package registers it by.
 */
export const MANAGE_AI_SETTINGS: string = `${AI_PERMISSION_REFS.manage.action}-${AI_PERMISSION_REFS.manage.resource}`;

/**
 * The key store for one request, over the request's own context: its
 * database, its sealing and its activity log.
 */
export function requestKeyStore(
  options: ResolvedOptions,
  ctx: PluginRouteContext
): KeyStore {
  return createKeyStore(options, {
    db: ctx.db,
    sealed: () => sealedValuesOf(ctx),
    audit: () => ctx.audit,
    logger: ctx.logger,
  });
}

/**
 * Who made a change and through which door: a person in the admin, or an
 * API key. The route's own permission check has already passed.
 */
export function changeBy(
  ctx: PluginRouteContext,
  req: Request
): SettingsChangeBy {
  return {
    actorUserId: ctx.user?.id ?? null,
    via: ctx.caller?.authMethod === "api-key" ? "api" : "settings",
    request: req,
  };
}

/** A body read as JSON, or refused, naming nothing it held. */
export async function jsonBody(req: Request): Promise<unknown> {
  try {
    return (await req.json()) as unknown;
  } catch {
    throw NextlyError.invalidInput({
      message: "The request's body must be JSON.",
      logContext: { reason: "ai-settings-body-not-json" },
    });
  }
}

const KEY_BODY = z.strictObject({ key: z.string() });

/**
 * The write-only key routes: save a provider's key, and remove it. Neither
 * answers with the key, nor any route at all: what comes back is where the
 * provider's key comes from and its last four characters. Each asks for
 * "Manage AI settings" in the route itself.
 */
export function keyRoutes(options: ResolvedOptions): PluginRoute[] {
  return [
    {
      method: "PUT",
      path: "/keys/:provider",
      requiredPermission: MANAGE_AI_SETTINGS,
      handler: async (req, ctx) => {
        const parsed = KEY_BODY.safeParse(await jsonBody(req));
        if (!parsed.success) {
          throw NextlyError.invalidInput({
            message: 'Send the key as { "key": "..." }.',
            logContext: { reason: "ai-key-body-invalid" },
          });
        }
        const view = await requestKeyStore(options, ctx).save({
          provider: ctx.params["provider"] ?? "",
          key: parsed.data.key,
          ...changeBy(ctx, req),
        });
        return respondMutation("The key is saved, encrypted.", view);
      },
    },
    {
      method: "DELETE",
      path: "/keys/:provider",
      requiredPermission: MANAGE_AI_SETTINGS,
      handler: async (req, ctx) => {
        const view = await requestKeyStore(options, ctx).remove({
          provider: ctx.params["provider"] ?? "",
          ...changeBy(ctx, req),
        });
        return respondMutation("The saved key is removed.", view);
      },
    },
  ];
}
