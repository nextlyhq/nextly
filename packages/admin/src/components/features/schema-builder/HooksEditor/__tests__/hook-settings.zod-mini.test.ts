import { describe, expect, it } from "vitest";

import {
  chainedAuditFieldsSettings,
  chainedAutoSlugSettings,
  chainedUniqueValidationSettings,
} from "@admin/test-utils/classic-zod/boundary-schemas";
import { expectSameOutcomes } from "@admin/test-utils/same-outcome";

import { getPrebuiltHook } from "../utils/prebuiltHooks";
import {
  getDefaultConfig,
  getDescription,
  getObjectShape,
  getZodTypeName,
  unwrapZodType,
} from "../utils/zodIntrospection";

/**
 * Each provided hook's settings schema judges, and reads to the hooks editor,
 * as the chained-API schema it replaced did. The editor draws its form from
 * the schema itself: each setting's description is its label, a default is
 * its starting value, and the wrapped type decides the control. So beside
 * parsing, what introspection reads from each must match too.
 */
const HOOKS = [
  ["auto-slug", chainedAutoSlugSettings],
  ["audit-fields", chainedAuditFieldsSettings],
  ["unique-validation", chainedUniqueValidationSettings],
] as const;

function settingsOf(id: string) {
  const hook = getPrebuiltHook(id);
  if (!hook) throw new Error(`no provided hook ${id}`);
  return hook.configSchema;
}

/** What the hooks editor reads of each setting. */
function editorReading(schema: Parameters<typeof getObjectShape>[0]) {
  return Object.entries(getObjectShape(schema)).map(([key, field]) => {
    const { innerSchema, hasDefault, isOptional, defaultValue } =
      unwrapZodType(field);
    return {
      key,
      description: getDescription(field),
      type: getZodTypeName(innerSchema),
      hasDefault,
      isOptional,
      defaultValue,
    };
  });
}

describe("provided hook settings on zod/mini", () => {
  it.each(HOOKS)(
    "%s judges settings as the chained schema did",
    (id, chained) => {
      expectSameOutcomes(chained, settingsOf(id), [
        {},
        { sourceField: "title" },
        {
          sourceField: "title",
          targetField: "handle",
          overwriteExisting: true,
        },
        { field: "email", caseInsensitive: true },
        { field: "email", errorMessage: "Taken" },
        { createdByField: "author", updatedByField: "editor" },
        { sourceField: 1, field: 2, createdByField: 3 },
        { overwriteExisting: "yes", caseInsensitive: "no" },
        null,
      ]);
    }
  );

  it.each(HOOKS)(
    "%s reads to the hooks editor as the chained schema did",
    (id, chained) => {
      const mini = settingsOf(id);
      const reading = editorReading(mini);
      // Every setting carries a description, so a lost one cannot pass as two
      // missing ones agreeing.
      expect(reading.every(setting => setting.description)).toBe(true);
      expect(reading).toStrictEqual(editorReading(chained));
      expect(getDefaultConfig(mini)).toStrictEqual(getDefaultConfig(chained));
    }
  );
});
