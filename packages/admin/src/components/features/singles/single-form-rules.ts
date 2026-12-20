/**
 * The rules a Single's form judges its values by.
 *
 * @module components/features/singles/single-form-rules
 */
import { zodResolver } from "@hookform/resolvers/zod";
import type { FieldConfig } from "nextly/config";
import { useCallback } from "react";

import {
  useRulesPastUnanswered,
  type FormRules,
  type RulesPastUnanswered,
} from "@admin/components/features/entries/unanswered-fields";
import {
  generateClientSchema,
  permissiveDocumentSchema,
} from "@admin/lib/field-validation";
import { withoutRequired } from "@admin/lib/form/not-required";

import { fixedIdentityNames } from "./identity-fields";

function schemaOf(fields: FieldConfig[], notRequired: ReadonlySet<string>) {
  try {
    // Always an update of the one existing document: the schema's edit mode.
    return generateClientSchema(withoutRequired(fields, notRequired), {
      mode: "edit",
    });
  } catch (error) {
    console.error("Failed to generate schema:", error);
    return permissiveDocumentSchema();
  }
}

/**
 * The Zod rules of the Single's fields. Singles render the title/slug their
 * config fixes read-only, so those fields are not required: submitting must
 * not error when they aren't user-entered. An author's own title or slug keeps
 * its rule, as any of their fields does.
 */
export function useSingleFormRules(schema: {
  fields: FieldConfig[];
  ownIdentityFields?: readonly string[] | undefined;
}): Pick<RulesPastUnanswered<FormRules>, "resolver" | "judges"> {
  return useRulesPastUnanswered(
    useCallback(
      (notRequired: ReadonlySet<string>) => ({
        resolver: zodResolver(
          schemaOf(
            schema.fields,
            new Set([...fixedIdentityNames(schema), ...notRequired])
          )
        ),
      }),
      [schema]
    )
  );
}
