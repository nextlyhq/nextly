import { AI_MODEL_ROLES, type AIModelRole } from "nextly/ai-contract";

import type { AIProviderKind } from "../options";

import { MODEL_LIST, type ModelAbility } from "./model-list";

/**
 * What each role needs of its model, and how a refusal says so: a task on
 * the "vision" role sends images, one on "embedding" wants vectors back, one
 * on "image" wants an image back.
 */
const ROLE_NEEDS: Readonly<
  Record<AIModelRole, { ability: ModelAbility; says: string }>
> = {
  fast: { ability: "text", says: "answer in text" },
  writer: { ability: "text", says: "answer in text" },
  vision: { ability: "images-in", says: "take images in" },
  embedding: { ability: "vectors", says: "turn text into vectors" },
  image: { ability: "image-out", says: "make images" },
};

/**
 * Whether a model can serve a role, from the dated list:
 *
 * - `known`: the list names it with what the role needs;
 * - `untested`: the list doesn't name it, so it is allowed and shown as
 *   untested until Test my key passes;
 * - `refused`: the list names it without what the role needs, and `reason`
 *   says why in plain words.
 */
export type RoleModelCheck =
  | { readonly verdict: "known" }
  | { readonly verdict: "untested" }
  | { readonly verdict: "refused"; readonly reason: string };

/** Whether `model`, on a provider of `kind`, can serve `role`. */
export function checkRoleModel(
  kind: AIProviderKind,
  role: AIModelRole,
  model: string
): RoleModelCheck {
  // An own property only: a model named after something on Object's
  // prototype (`constructor`) is a name the list doesn't know.
  const listed = MODEL_LIST[kind].models;
  if (!Object.prototype.hasOwnProperty.call(listed, model)) {
    return { verdict: "untested" };
  }
  const need = ROLE_NEEDS[role];
  return listed[model].includes(need.ability)
    ? { verdict: "known" }
    : {
        verdict: "refused",
        reason: `"${model}" can't ${need.says}, which the "${role}" role needs`,
      };
}

/**
 * The model proposed for each role a provider of `kind` offers, from the
 * dated list, for the owner to keep or change before saving. A role the
 * provider has no model for is left out.
 */
export function proposedModels(
  kind: AIProviderKind
): Partial<Record<AIModelRole, string>> {
  const proposed = MODEL_LIST[kind].proposed;
  const out: Partial<Record<AIModelRole, string>> = {};
  for (const role of AI_MODEL_ROLES) {
    const model = proposed[role];
    if (model !== undefined) out[role] = model;
  }
  return out;
}
