import { AI_MODEL_ROLES, type AIModelRole } from "nextly/ai-contract";

import type { AIProviderKind } from "../options";

import { MODEL_LIST, type ModelAbility } from "./model-list";

/** How a refusal says what a model lacks, ability by ability. */
const CAN: Readonly<Record<ModelAbility, string>> = {
  text: "answer in text",
  "images-in": "take images in",
  vectors: "turn text into vectors",
  "image-out": "make images",
};

/**
 * What each role needs of its model, every ability of it: a task on the
 * "vision" role sends images and reads a text answer, one on "embedding"
 * wants vectors back, one on "image" wants an image back.
 */
const ROLE_NEEDS: Readonly<Record<AIModelRole, readonly ModelAbility[]>> = {
  fast: ["text"],
  writer: ["text"],
  vision: ["text", "images-in"],
  embedding: ["vectors"],
  image: ["image-out"],
};

/**
 * Whether a model can serve a role, from the dated list:
 *
 * - `known`: the list names it with what the role needs;
 * - `untested`: the list doesn't name it, so it is allowed and shown as
 *   untested: nothing has tested it yet;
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
  // The first ability the role needs that the model lacks, named in the
  // refusal; none lacking, the model is known to serve the role.
  const lacking = ROLE_NEEDS[role].find(
    ability => !listed[model].includes(ability)
  );
  return lacking === undefined
    ? { verdict: "known" }
    : {
        verdict: "refused",
        reason: `"${model}" can't ${CAN[lacking]}, which the "${role}" role needs`,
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
