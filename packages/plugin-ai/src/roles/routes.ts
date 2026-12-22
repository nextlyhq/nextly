import {
  NextlyError,
  respondDoc,
  respondMutation,
  type PluginRoute,
  type PluginRouteContext,
} from "@nextlyhq/plugin-sdk";
import { AI_MODEL_ROLES, type AIModelRole } from "nextly/ai-contract";

import {
  changeBy,
  jsonBody,
  MANAGE_AI_SETTINGS,
  requestKeyStore,
} from "../keys/routes";
import type { KeyStore, ProviderKeyView } from "../keys/store";
import {
  isSetUp,
  NOT_SET_UP_NOTE,
  type AIProviderKind,
  type ResolvedOptions,
} from "../options";

import { MODEL_LIST } from "./model-list";
import { proposedModels } from "./models";
import { resolveRoles, type ResolvedRole } from "./resolve";
import { createRoleStore, type RoleStore } from "./store";
import { readTestedModels } from "./tested";

/** One provider as the AI settings show it: its key and the models proposed for it. */
interface ProviderView {
  readonly id: string;
  readonly kind: AIProviderKind;
  readonly key: ProviderKeyView;
  /** The model proposed for each role the provider offers, from the dated list. */
  readonly proposed: Partial<Record<AIModelRole, string>>;
  /** The day the dated list was read for this kind of provider. */
  readonly listChecked: string;
  /** Why nothing is proposed, when nothing is. */
  readonly note: string | null;
}

/** One role as the AI settings show it. */
type RoleView =
  | (ResolvedRole & {
      /** A fallback is set: content may go to a second provider. */
      readonly secondProvider: boolean;
    })
  | null;

/** Everything the AI settings show about providers, keys and roles. */
interface AISettingsStatus {
  /**
   * Why AI can't run yet, while the config names no provider: what to add
   * and where. Null once a provider is named.
   */
  readonly providerNeeded: string | null;
  /** Whether keys may be saved here; false when the config turned it off. */
  readonly storedKeys: boolean;
  readonly providers: readonly ProviderView[];
  readonly roles: Readonly<Record<AIModelRole, RoleView>>;
  /**
   * Keys saved for providers the config no longer lists: never used, listed
   * so they can be removed (`DELETE /keys/:provider`).
   */
  readonly unusedKeys: Awaited<ReturnType<KeyStore["unused"]>>;
}

function requestRoleStore(
  options: ResolvedOptions,
  ctx: PluginRouteContext
): RoleStore {
  return createRoleStore(options, { db: ctx.db, audit: () => ctx.audit });
}

/** The role a path names, or a refusal. */
function roleOf(ctx: PluginRouteContext): AIModelRole {
  const role = ctx.params["role"];
  const known = AI_MODEL_ROLES.find(each => each === role);
  if (known === undefined) {
    // A fixed answer: the path's text is never echoed back.
    throw NextlyError.notFound({
      message: `There is no such role. The roles are ${AI_MODEL_ROLES.join(", ")}.`,
      logContext: {
        reason: "ai-role-unknown",
        role: role?.slice(0, 40) ?? null,
      },
    });
  }
  return known;
}

/** The AI settings' status for one request: providers, keys and roles. */
async function statusOf(
  options: ResolvedOptions,
  ctx: PluginRouteContext
): Promise<AISettingsStatus> {
  const store = requestKeyStore(options, ctx);
  const keys = await store.views();
  const resolved = resolveRoles(
    options,
    await requestRoleStore(options, ctx).stored(),
    await readTestedModels(ctx.db)
  );
  const view = (role: AIModelRole): RoleView => {
    const one = resolved[role];
    return one === undefined
      ? null
      : { ...one, secondProvider: one.fallback !== undefined };
  };
  const roles: Record<AIModelRole, RoleView> = {
    fast: view("fast"),
    writer: view("writer"),
    vision: view("vision"),
    embedding: view("embedding"),
    image: view("image"),
  };
  return {
    providerNeeded: isSetUp(options) ? null : NOT_SET_UP_NOTE,
    storedKeys: options.storedKeys,
    providers: options.providers.map((provider, index) => {
      const list = MODEL_LIST[provider.kind];
      const key = keys[index];
      // `views` answers one view per configured provider, in their order.
      if (key === undefined || key.provider !== provider.id) {
        throw NextlyError.internal({
          logContext: { reason: "ai-key-view-missing", provider: provider.id },
        });
      }
      return {
        id: provider.id,
        kind: provider.kind,
        key,
        proposed: proposedModels(provider.kind),
        listChecked: list.checked,
        note: list.note ?? null,
      };
    }),
    roles,
    unusedKeys: await store.unused(),
  };
}

/**
 * The AI settings' routes for roles: the status the settings page reads
 * (each provider's key as its source and last four characters, the models
 * proposed for it, and which model serves each role and where it was set),
 * and saving or clearing a role's model. Each asks for "Manage AI settings"
 * in the route itself.
 */
export function roleRoutes(options: ResolvedOptions): PluginRoute[] {
  return [
    {
      method: "GET",
      path: "/settings",
      requiredPermission: MANAGE_AI_SETTINGS,
      handler: async (_req, ctx) =>
        respondDoc(await statusOf(options, ctx), {
          headers: { "Cache-Control": "private, no-store" },
        }),
    },
    {
      method: "PUT",
      path: "/roles/:role",
      requiredPermission: MANAGE_AI_SETTINGS,
      handler: async (req, ctx) => {
        const role = roleOf(ctx);
        await requestRoleStore(options, ctx).set({
          role,
          mapping: await jsonBody(req),
          ...changeBy(ctx, req),
        });
        return respondMutation(
          "The role's model is saved.",
          (await statusOf(options, ctx)).roles[role]
        );
      },
    },
    {
      method: "DELETE",
      path: "/roles/:role",
      requiredPermission: MANAGE_AI_SETTINGS,
      handler: async (req, ctx) => {
        const role = roleOf(ctx);
        await requestRoleStore(options, ctx).clear({
          role,
          ...changeBy(ctx, req),
        });
        return respondMutation(
          "The role's model is cleared.",
          (await statusOf(options, ctx)).roles[role]
        );
      },
    },
  ];
}
