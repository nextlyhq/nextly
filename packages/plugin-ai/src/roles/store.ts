import {
  NextlyError,
  type PluginAuditApi,
  type PluginContext,
} from "@nextlyhq/plugin-sdk";
import { eq, inArray } from "@nextlyhq/plugin-sdk/db";
import { AI_MODEL_ROLES, type AIModelRole } from "nextly/ai-contract";
import { z } from "zod";

import { ROLE_AUDIT_KINDS } from "../keys/audit";
import type { AIProviderKind, AIRoleModel, ResolvedOptions } from "../options";
import { settings } from "../schema/tables";

import { checkRoleModel } from "./models";

/** The settings row a role's mapping is saved under: one row per role. */
function settingKey(role: AIModelRole): string {
  return `role.${role}`;
}

export const ROLE_SETTING_KEYS: readonly string[] =
  AI_MODEL_ROLES.map(settingKey);

const TARGET: { provider: z.ZodString; model: z.ZodString } = {
  provider: z.string().min(1).max(40),
  model: z.string().min(1).max(200),
};

/**
 * A role's mapping as the AI settings send and store it. Parsed on the way
 * in and again on the way out, so a row edited by hand into another shape is
 * not used rather than trusted.
 */
export const ROLE_MAPPING: z.ZodType<AIRoleModel> = z.strictObject({
  ...TARGET,
  fallback: z.strictObject(TARGET).optional(),
});

/** Who changed a role, and through which door, for the activity log. */
export interface RoleChange {
  readonly role: AIModelRole;
  readonly actorUserId: string | null;
  readonly via: "settings" | "api" | "cli";
  readonly request?: Request;
}

/** What the store reaches: the plugin's database and the activity log. */
export interface RoleStoreDeps {
  readonly db: PluginContext["db"];
  readonly audit: () => PluginAuditApi | undefined;
}

/** Role mappings saved in the AI settings, beside those in the config. */
export interface RoleStore {
  /** Every saved mapping, by role; one that no longer parses is left out. */
  stored(): Promise<Partial<Record<AIModelRole, AIRoleModel>>>;
  /** Saves a role's mapping, refusing one the config sets or that can't serve the role. */
  set(change: RoleChange & { readonly mapping: unknown }): Promise<void>;
  /** Removes a role's saved mapping, refusing one the config sets. */
  clear(change: RoleChange): Promise<void>;
  /**
   * The checks a save makes before it writes, made alone and writing
   * nothing: refuses a role the config sets, or a mapping that can't serve
   * the role, as `set` would. For a plan, so a change refused at the run is
   * refused before anything else is written.
   */
  check(change: {
    readonly role: AIModelRole;
    readonly mapping: unknown;
  }): void;
}

function refused(
  reason: string,
  message: string,
  context: Record<string, unknown>
): NextlyError {
  return NextlyError.invalidInput({
    message,
    logContext: { reason, ...context },
  });
}

/**
 * A mapping sent to be saved, checked: it has its shape, each provider is
 * configured, no model is one the dated list knows can't serve the role, and
 * the fallback is on another provider. Refused with the reason otherwise.
 */
function checkedMapping(
  role: AIModelRole,
  sent: unknown,
  kindOf: ReadonlyMap<string, AIProviderKind>
): AIRoleModel {
  const parsed = ROLE_MAPPING.safeParse(sent);
  if (!parsed.success) {
    throw refused(
      "ai-role-mapping-invalid",
      "A role's model needs a provider and a model's name.",
      { role }
    );
  }
  const mapping = parsed.data;
  const targets =
    mapping.fallback === undefined ? [mapping] : [mapping, mapping.fallback];
  for (const target of targets) {
    const kind = kindOf.get(target.provider);
    if (kind === undefined) {
      throw refused(
        "ai-role-provider-unknown",
        `The provider "${target.provider}" isn't set up on this site.`,
        { role, provider: target.provider }
      );
    }
    const check = checkRoleModel(kind, role, target.model);
    if (check.verdict === "refused") {
      throw refused(
        "ai-role-model-unsuitable",
        `This model can't serve the role: ${check.reason}.`,
        { role, provider: target.provider, model: target.model }
      );
    }
  }
  if (mapping.fallback?.provider === mapping.provider) {
    throw refused(
      "ai-role-fallback-same-provider",
      "A fallback on the same provider fails with it: choose another provider's model.",
      { role, provider: mapping.provider }
    );
  }
  return mapping;
}

/** The role-mapping store over the package's `ai__settings` table. */
export function createRoleStore(
  options: ResolvedOptions,
  deps: RoleStoreDeps
): RoleStore {
  const table = deps.db.table(settings);
  const kindOf = new Map(
    options.providers.map(provider => [provider.id, provider.kind])
  );

  /** Refuses a change to a role the config sets: the config wins, read-only. */
  const notInConfig = (role: AIModelRole): void => {
    if (options.roles[role] !== undefined) {
      throw new NextlyError({
        code: "BUSINESS_RULE_VIOLATION",
        publicMessage: `The "${role}" role is set in the site's configuration, so it can't be changed here.`,
        logContext: { reason: "ai-role-set-in-config", role },
      });
    }
  };

  return {
    check: change => {
      notInConfig(change.role);
      checkedMapping(change.role, change.mapping, kindOf);
    },

    stored: async () => {
      const rows = await deps.db
        .select(settings)
        .where(inArray(table.key, ROLE_SETTING_KEYS))
        .all();
      const out: Partial<Record<AIModelRole, AIRoleModel>> = {};
      for (const role of AI_MODEL_ROLES) {
        const row = rows.find(each => each.key === settingKey(role));
        const parsed = ROLE_MAPPING.safeParse(row?.value);
        if (parsed.success) out[role] = parsed.data;
      }
      return out;
    },

    set: async change => {
      // Preconditions before the write: the config doesn't set the role,
      // and the mapping is one the role may have.
      notInConfig(change.role);
      const mapping = checkedMapping(change.role, change.mapping, kindOf);
      const key = settingKey(change.role);
      // The row is replaced when there is one, else added. Two first saves
      // of a role at once both find no row; the one whose insert loses to the
      // unique key replaces the row the other added, so neither request fails.
      const replace = () =>
        deps.db
          .update(settings, { value: mapping, updatedBy: change.actorUserId })
          .where(eq(table.key, key));
      if ((await replace()) === 0) {
        try {
          await deps.db.insert(settings, {
            key,
            value: mapping,
            updatedBy: change.actorUserId,
          });
        } catch (insertFailed) {
          if ((await replace()) === 0) throw insertFailed;
        }
      }
      await deps.audit()?.write({
        kind: ROLE_AUDIT_KINDS.set,
        actorUserId: change.actorUserId,
        ...(change.request === undefined ? {} : { request: change.request }),
        metadata: {
          role: change.role,
          provider: mapping.provider,
          model: mapping.model,
          ...(mapping.fallback === undefined
            ? {}
            : {
                fallbackProvider: mapping.fallback.provider,
                fallbackModel: mapping.fallback.model,
              }),
          via: change.via,
        },
      });
    },

    clear: async change => {
      notInConfig(change.role);
      const removed = await deps.db
        .delete(settings)
        .where(eq(table.key, settingKey(change.role)));
      if (removed > 0) {
        await deps.audit()?.write({
          kind: ROLE_AUDIT_KINDS.cleared,
          actorUserId: change.actorUserId,
          ...(change.request === undefined ? {} : { request: change.request }),
          metadata: { role: change.role, via: change.via },
        });
      }
    },
  };
}
