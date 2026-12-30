import { AI_MODEL_ROLES, type AIModelRole } from "nextly/ai-contract";

import type {
  AIModelTarget,
  AIProviderKind,
  AIRoleModel,
  ResolvedOptions,
} from "../options";

import { checkRoleModel } from "./models";
import { testedName, type TestedModels } from "./tested";

/** Where a role's model was set: the config, or the AI settings. */
export type RoleSetIn = "config" | "settings";

/** One model a role calls, with whether the dated list knows it can serve the role. */
export interface RoleModelTarget extends AIModelTarget {
  /**
   * `known` for a model the dated list knows can serve the role; `tested`
   * for one the list doesn't know that Test my key has passed; `untested`
   * for one the list doesn't know that nothing has tested yet.
   */
  readonly tested: "known" | "tested" | "untested";
}

/** The model serving one role, as runs and the AI settings see it. */
export interface ResolvedRole extends RoleModelTarget {
  readonly role: AIModelRole;
  /**
   * `config` when the config sets the role, which then can't be changed in
   * the AI settings and is shown as "set in config".
   */
  readonly setIn: RoleSetIn;
  /** The model asked when the first provider fails, if the owner set one. */
  readonly fallback?: RoleModelTarget;
}

/** Every role that has a model, by role. */
export type ResolvedRoles = Partial<Record<AIModelRole, ResolvedRole>>;

/**
 * One model, checked against the provider it names: undefined when that
 * provider isn't configured, or the dated list knows the model can't serve
 * the role. The config's roles were refused for either at start; a mapping
 * saved in the AI settings may name a provider since removed from the
 * config, and is then not used.
 */
function targetOf(
  role: AIModelRole,
  target: AIModelTarget,
  kindOf: ReadonlyMap<string, AIProviderKind>,
  passed: TestedModels
): RoleModelTarget | undefined {
  const kind = kindOf.get(target.provider);
  if (kind === undefined) return undefined;
  const check = checkRoleModel(kind, role, target.model);
  if (check.verdict === "refused") return undefined;
  // A model the list doesn't know loses its untested mark once Test my key
  // has passed it for this role: a pass for another role it serves proves
  // nothing of this one.
  const tested =
    check.verdict === "untested" && passed.has(testedName(target, role))
      ? "tested"
      : check.verdict;
  return { provider: target.provider, model: target.model, tested };
}

/**
 * Which model serves each role: the config's mapping where it sets the role,
 * whole, fallback included; otherwise the one saved in the AI settings. The
 * config wins because it is what the deployed code says and a team reviews;
 * a screen never silently overrides it.
 */
export function resolveRoles(
  options: ResolvedOptions,
  stored: Partial<Record<AIModelRole, AIRoleModel>>,
  // The models Test my key passed, which the AI settings read; a run, which
  // reads no mark, gives none.
  passed: TestedModels = new Set()
): ResolvedRoles {
  const kindOf = new Map(
    options.providers.map(provider => [provider.id, provider.kind])
  );
  const resolved: ResolvedRoles = {};
  for (const role of AI_MODEL_ROLES) {
    const fromConfig = options.roles[role];
    const mapping = fromConfig ?? stored[role];
    if (mapping === undefined) continue;
    const first = targetOf(role, mapping, kindOf, passed);
    if (first === undefined) continue;
    const fallback =
      mapping.fallback === undefined ||
      mapping.fallback.provider === mapping.provider
        ? undefined
        : targetOf(role, mapping.fallback, kindOf, passed);
    resolved[role] = {
      role,
      ...first,
      setIn: fromConfig === undefined ? "settings" : "config",
      ...(fallback === undefined ? {} : { fallback }),
    };
  }
  return resolved;
}
