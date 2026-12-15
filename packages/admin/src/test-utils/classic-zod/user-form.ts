/**
 * The user forms' schema as it was written with zod's chained API, before the
 * move to `zod/mini`, kept unchanged so the equivalence test can run it beside
 * `types/userform`'s replacement on the same inputs
 * (`test-utils/same-outcome`). Test-only: no admin route imports this.
 *
 * @module test-utils/classic-zod/user-form
 */
import { z } from "zod";

import { passwordSchema } from "@admin/lib/password-schema";
import { SIGN_IN_METHODS } from "@admin/types/userform";

const rolesSchema = z.array(z.string().min(1)).default([]);

/** Both forms need at least one role, reported at `roles`. */
function requireRoles(roles: string[] | undefined, ctx: z.RefinementCtx): void {
  if (roles && roles.length > 0) return;
  ctx.addIssue({
    code: z.ZodIssueCode.custom,
    message: "Select at least one role",
    path: ["roles"],
  });
}

/**
 * Adds an issue at `password` for each rule the password misses. Both forms
 * use the admin's copy of the server's rule, the one every other password
 * form uses, so an admin can set exactly the passwords the server accepts and
 * sees each unmet rule as its own message.
 */
function addPasswordIssues(password: string, ctx: z.RefinementCtx): void {
  const result = passwordSchema.safeParse(password);
  if (result.success) return;
  for (const issue of result.error.issues) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: issue.message,
      path: ["password"],
    });
  }
}

const avatarUrlSchema = z
  .string()
  .trim()
  // Accept either a fully-qualified URL (https://cdn.example.com/foo.png)
  // OR a server-relative path (/uploads/foo.png) returned by the local
  // media adapter. The previous `.url()` validator rejected relative
  // paths, which silently blocked submission whenever a user picked
  // an avatar from the local media library.
  .refine(
    val => val === "" || /^(https?:\/\/.+|\/.+)$/.test(val),
    "Enter a valid URL or media path"
  )
  .optional()
  .or(z.literal(""));

export function chainedUserFormSchema(isEdit: boolean) {
  const base = {
    fullName: z.string().trim().min(1, "Full name is required"),
    email: z.string().trim().email("Enter a valid email"),
    avatarUrl: avatarUrlSchema,
    active: z.boolean().optional(),
    // Roles optional in schema, but required by the refinement below.
    roles: rolesSchema.optional(),
  };

  if (isEdit) {
    return z
      .object({
        ...base,
        password: z.string().optional(),
      })
      .passthrough()
      .superRefine((data, ctx) => {
        requireRoles(data.roles, ctx);
        // Only validated when a value is supplied — an empty field means
        // "keep the current password".
        if (data.password) addPasswordIssues(data.password, ctx);
      });
  }

  // Create: the sign-in method decides whether a password is even collected.
  // In invite mode there is no password field, so password validation only
  // applies when the admin chooses to set one now.
  return z
    .object({
      ...base,
      signInMethod: z.enum(SIGN_IN_METHODS).default("invite"),
      password: z.string().optional(),
    })
    .passthrough()
    .superRefine((data, ctx) => {
      requireRoles(data.roles, ctx);

      if (data.signInMethod === "password") {
        addPasswordIssues(data.password ?? "", ctx);
      }
    });
}
