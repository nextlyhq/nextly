import type { AIKeyTestCheck } from "nextly/ai-contract";

import type { AIProviderKind } from "../options";
import { checkRoleModel } from "../roles/models";

/**
 * The "image" role's line, checked without making an image: from the
 * provider's own list of models, as the package ships it dated. A model the
 * list names as making images passes; one the list doesn't name (an Azure
 * deployment, a service of OpenAI's kind, a model newer than the list) is
 * not tested, since only making an image would prove it, and that costs
 * real money. A model the list knows can't make images never reaches here:
 * the role refuses it when it is set.
 */
export function imageRoleCheck(
  provider: { readonly id: string; readonly kind: AIProviderKind },
  model: string,
  fallback: boolean
): AIKeyTestCheck {
  const verdict = checkRoleModel(provider.kind, "image", model).verdict;
  const base = {
    kind: "role" as const,
    provider: provider.id,
    role: "image" as const,
    fallback,
    model,
    code: null,
    docs: null,
    ms: null,
    costMicroUsd: null,
  };
  return verdict === "known"
    ? {
        ...base,
        result: "passed",
        message: `"${provider.id}"'s list of models names "${model}" as making images. No image was made.`,
      }
    : {
        ...base,
        result: "not-tested",
        message: `Not tested: "${provider.id}"'s list of models doesn't name "${model}", and only making an image, which costs money, would test it.`,
      };
}
