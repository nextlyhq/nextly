/**
 * The user field form's schema as it was written with zod's chained API,
 * before the move to `zod/mini`, kept unchanged so the equivalence test can run
 * it beside `UserFieldForm/schemas/userFieldSchema`'s replacement on the same
 * inputs (`test-utils/same-outcome`). The reserved names and the length-bound
 * types are the live module's, so only the schema itself is frozen here.
 * Test-only: no admin route imports this.
 *
 * @module test-utils/classic-zod/user-field-schema
 */
import * as z from "zod";

import {
  LENGTH_BOUND_TYPES,
  RESERVED_FIELD_NAMES,
  type UserFieldFormValues,
} from "@admin/components/features/settings/UserFieldForm/schemas/userFieldSchema";

const GENERATED_NAME_PATTERN = /^[a-z][a-z0-9_]*$/;

export function chainedUserFieldSchema(mode: "create" | "edit") {
  // Checked only while the form is inventing the name. In edit mode the input
  // is disabled, the stored value is submitted back untouched, and the server
  // refuses to change it regardless, so holding it to this form's house style
  // rejects nothing anyone could fix. It only makes a field the server
  // accepted, such as `phoneNumber`, impossible to relabel here.
  const nameSchema =
    mode === "create"
      ? z
          .string()
          .min(1, "Field name is required")
          .max(64)
          .regex(
            GENERATED_NAME_PATTERN,
            "Must start with a letter and contain only lowercase letters, numbers, and underscores"
          )
      : z.string();

  return z
    .object({
      label: z.string().min(1, "Label is required").max(255),
      name: nameSchema,
      // Accepts any non-empty type id so a plugin-contributed users-surface
      // type validates client-side; the server does the authoritative,
      // surface-gated check against the field-type registry.
      type: z.string().min(1, "Field type is required"),
      required: z.boolean(),
      defaultValue: z.string().optional().or(z.literal("")),
      options: z.array(
        z.object({
          label: z.string(),
          value: z.string(),
        })
      ),
      hasMany: z.boolean(),
      minLength: z.string(),
      maxLength: z.string(),
      minValue: z.string(),
      maxValue: z.string(),
      placeholder: z.string().optional().or(z.literal("")),
      description: z.string().optional().or(z.literal("")),
      isActive: z.boolean(),
    })
    .superRefine((data, ctx) => {
      // Answers before a round trip; the server decides. Edit mode is exempt
      // because the name is fixed once the field exists and is submitted back
      // unchanged — a stored name that predates the server guard would
      // otherwise fail here with no way to correct it from this form.
      if (
        mode === "create" &&
        RESERVED_FIELD_NAMES.has(data.name.toLowerCase())
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "This field name is reserved and cannot be used",
          path: ["name"],
        });
      }

      // Options required for select/radio types
      if (data.type === "select" || data.type === "radio") {
        const validOptions = data.options.filter(
          o => o.label.trim() && o.value.trim()
        );
        if (validOptions.length === 0) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message:
              "At least one option with a label and value is required for this field type",
            path: ["options"],
          });
        }

        // Report every duplicated value at once — fixing one collision
        // must not reveal the next as a surprise on resubmit.
        const counts = new Map<string, number>();
        for (const opt of validOptions) {
          counts.set(opt.value, (counts.get(opt.value) ?? 0) + 1);
        }
        const duplicates = [...counts.entries()]
          .filter(([, count]) => count > 1)
          .map(([value]) => `"${value}"`);
        if (duplicates.length > 0) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `Duplicate option values: ${duplicates.join(", ")}`,
            path: ["options"],
          });
        }
      }

      // Bounds: blank means unconstrained; otherwise a number, and the pair
      // must not cross.
      const checkPair = (
        minRaw: string,
        maxRaw: string,
        minPath: keyof UserFieldFormValues,
        maxPath: keyof UserFieldFormValues,
        integer: boolean
      ) => {
        const check = (raw: string, path: keyof UserFieldFormValues) => {
          if (!raw.trim()) return null;
          const parsed = Number(raw);
          // maxLength has a floor of 1 (a zero-length maximum admits nothing
          // and the API refuses it); minLength's floor stays 0.
          const floor = path === "maxLength" ? 1 : 0;
          if (
            !Number.isFinite(parsed) ||
            (integer && !Number.isInteger(parsed)) ||
            (integer && parsed < floor)
          ) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              message: integer
                ? "Must be a whole number of characters"
                : "Must be a number",
              path: [path],
            });
            return null;
          }
          return parsed;
        };
        const minParsed = check(minRaw, minPath);
        const maxParsed = check(maxRaw, maxPath);
        if (minParsed != null && maxParsed != null && minParsed > maxParsed) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: "Minimum cannot exceed maximum",
            path: [minPath],
          });
        }
      };
      if (LENGTH_BOUND_TYPES.includes(data.type)) {
        checkPair(
          data.minLength,
          data.maxLength,
          "minLength",
          "maxLength",
          true
        );
      }
      if (data.type === "number") {
        checkPair(data.minValue, data.maxValue, "minValue", "maxValue", false);
      }
    });
}
