/**
 * The rules an entry's form judges its values by.
 *
 * @module components/features/entries/EntryForm/entry-form-rules
 */
import { zodResolver } from "@hookform/resolvers/zod";
import type { FieldConfig } from "nextly/config";
import { useCallback, useRef, type RefObject } from "react";
import type { Resolver, UseFormReturn } from "react-hook-form";

import {
  unansweredFieldsOf,
  useRulesPastUnanswered,
} from "@admin/components/features/entries/unanswered-fields";
import {
  generateClientSchema,
  permissiveDocumentSchema,
} from "@admin/lib/field-validation";
import { withoutRequired } from "@admin/lib/form/not-required";

import { recordPublishRules } from "./publish-holds";

type Values = Record<string, unknown>;

/** The rules of a publish, and those of a draft's save. */
function schemasOf(
  fields: FieldConfig[],
  notRequired: ReadonlySet<string>,
  mode: "create" | "edit"
) {
  try {
    const judged = withoutRequired(fields, notRequired);
    return [
      generateClientSchema(judged, { mode }),
      generateClientSchema(judged, { mode, draft: true }),
    ] as const;
  } catch (error) {
    console.error("Failed to generate schema:", error);
    // Fallback to permissive schema
    const permissive = permissiveDocumentSchema();
    return [permissive, permissive] as const;
  }
}

/**
 * The Zod rules of the collection's fields, for the form's mode. A draft's save
 * leaves `required` to publishing, as the server does: Save Draft keeps an entry
 * a draft, so its required fields may still be empty.
 */
export function useEntryFormRules(
  fields: FieldConfig[],
  mode: "create" | "edit"
): {
  resolver: Resolver<Values>;
  /**
   * Which of the two the form judges by: the latest submission's. Read by the
   * resolver at each validation, so a re-validation after a refused save
   * judges as that save did.
   */
  savesDraft: RefObject<boolean>;
  /** Tells the rules the form they judge, and the view beside it theirs. */
  judges: (
    form: UseFormReturn<Values>,
    collection: { status?: boolean | undefined }
  ) => void;
} {
  const savesDraft = useRef(false);
  const rulesFor = useCallback(
    (notRequired: ReadonlySet<string>) => {
      const [schema, draftSchema] = schemasOf(fields, notRequired, mode);
      const full = zodResolver(schema);
      const draft = zodResolver(draftSchema);
      const resolver: typeof full = (values, context, options) =>
        (savesDraft.current ? draft : full)(values, context, options);
      return { schema, resolver };
    },
    [fields, mode]
  );
  const { resolver, rulesNow, judges } = useRulesPastUnanswered(rulesFor);
  // The rules Publish judges the form by, for a view that lists what would
  // hold publishing before it is pressed (`useDocumentPublishHolds`): only
  // where the collection publishes, since elsewhere they hold Save.
  const judgesWith = useCallback(
    (
      form: UseFormReturn<Values>,
      collection: { status?: boolean | undefined }
    ) => {
      judges(form);
      const unanswered = unansweredFieldsOf(form);
      recordPublishRules(
        form.control,
        {
          safeParse: values =>
            rulesNow().schema.safeParse(unanswered.without(values as Values)),
        },
        collection
      );
    },
    [judges, rulesNow]
  );
  return { resolver, savesDraft, judges: judgesWith };
}
