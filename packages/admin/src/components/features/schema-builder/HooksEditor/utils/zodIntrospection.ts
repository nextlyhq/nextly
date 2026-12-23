/**
 * Zod Introspection Utilities
 *
 * Helpers for introspecting Zod schemas at runtime to dynamically
 * render configuration forms. Compatible with Zod v4.
 *
 * @module components/features/schema-builder/HooksEditor/utils/zodIntrospection
 */

import { z } from "@admin/lib/forms/form-zod";

// Zod internals (_zod.def, _def) have no public type definition;
// we use Record<string, unknown> with targeted casts for runtime introspection.
export type AnyDef = Record<string, unknown>;

/**
 * Helper to get Zod internal def (works with Zod v4)
 */
export function getZodDef(schema: z.core.$ZodType): AnyDef {
  // Zod v4 uses _zod.def
  const s = schema as unknown as Record<string, unknown>;
  const zodInternal = s._zod as Record<string, unknown> | undefined;
  return (zodInternal?.def as AnyDef) || (s._def as AnyDef) || {};
}

/**
 * Helper to check Zod type names (works with Zod v4)
 */
export function getZodTypeName(schema: z.core.$ZodType): string {
  const def = getZodDef(schema);
  if (def?.type) return def.type as string;
  if (def?.typeName) return def.typeName as string;
  // Fallback to constructor name
  return schema.constructor.name;
}

/**
 * Check if a Zod schema is a specific type
 */
export function isZodType(schema: z.core.$ZodType, typeName: string): boolean {
  return getZodTypeName(schema) === typeName;
}

/**
 * Unwrap default/optional wrappers to get the inner type
 */
export function unwrapZodType(schema: z.core.$ZodType): {
  innerSchema: z.core.$ZodType;
  hasDefault: boolean;
  isOptional: boolean;
  defaultValue?: unknown;
} {
  let innerSchema = schema;
  let hasDefault = false;
  let isOptional = false;
  let defaultValue: unknown;

  // Check for default wrapper
  if (isZodType(innerSchema, "default")) {
    hasDefault = true;
    const def = getZodDef(innerSchema);
    defaultValue =
      typeof def?.defaultValue === "function"
        ? (def.defaultValue as () => unknown)()
        : def?.defaultValue;
    innerSchema = (def?.innerType as z.core.$ZodType) || innerSchema;
  }

  // Check for optional wrapper
  if (isZodType(innerSchema, "optional")) {
    isOptional = true;
    const def = getZodDef(innerSchema);
    innerSchema = (def?.innerType as z.core.$ZodType) || innerSchema;
  }

  return { innerSchema, hasDefault, isOptional, defaultValue };
}

/**
 * A schema's description, as zod's global registry holds it: where
 * `z.describe()` and the chained API's `.describe()` both keep it. The
 * chained API also reads it back as `.description`, which `zod/mini` schemas
 * do not carry.
 */
export function getDescription(schema: z.core.$ZodType): string | undefined {
  return z.globalRegistry.get(schema)?.description;
}

/**
 * Get default config values from a Zod schema
 */
export function getDefaultConfig(
  schema: z.core.$ZodType
): Record<string, unknown> {
  const defaults: Record<string, unknown> = {};

  if (!isZodType(schema, "object")) {
    return defaults;
  }

  // Get shape from object schema
  const objectDef = getZodDef(schema);
  const shape = (objectDef?.shape || {}) as Record<string, z.core.$ZodType>;

  for (const [key, fieldSchema] of Object.entries(shape)) {
    const zodField = fieldSchema;
    const { innerSchema, hasDefault, defaultValue } = unwrapZodType(zodField);

    if (hasDefault && defaultValue !== undefined) {
      defaults[key] = defaultValue;
    } else if (isZodType(innerSchema, "boolean")) {
      defaults[key] = false;
    } else if (isZodType(innerSchema, "string")) {
      defaults[key] = "";
    } else if (isZodType(innerSchema, "array")) {
      defaults[key] = [];
    }
  }

  return defaults;
}

/**
 * Get the shape of a Zod object schema (Zod v4 compatible)
 */
export function getObjectShape(
  schema: z.core.$ZodType
): Record<string, z.core.$ZodType> {
  const def = getZodDef(schema);
  return (def?.shape || {}) as Record<string, z.core.$ZodType>;
}

/**
 * Check if schema has URL validation (Zod v4 compatible)
 */
export function hasUrlCheck(schema: z.core.$ZodType): boolean {
  const def = getZodDef(schema);
  const checks = (def?.checks || []) as AnyDef[];
  return checks.some((check: AnyDef) => check?.kind === "url");
}

/**
 * Get enum values from a Zod enum schema (Zod v4 compatible)
 */
export function getEnumValues(schema: z.core.$ZodType): string[] {
  const def = getZodDef(schema);
  // Zod v4 stores enum values differently
  if (def?.entries) {
    return Object.keys(def.entries);
  }
  if (def?.values) {
    return def.values as string[];
  }
  return [];
}

/**
 * Get inner type of array schema (Zod v4 compatible)
 */
export function getArrayInnerType(
  schema: z.core.$ZodType
): z.core.$ZodType | null {
  const def = getZodDef(schema);
  return (
    (def?.element as z.core.$ZodType) || (def?.type as z.core.$ZodType) || null
  );
}
