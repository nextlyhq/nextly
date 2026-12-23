import { z } from "zod";

/**
 * The three token types that determine how permissions are resolved at request time.
 * - "read-only"   — resolves to the creator's read-* permissions only
 * - "full-access" — resolves to the creator's full permission set
 * - "role-based"  — resolves to the permissions of the selected role
 */
export const ApiKeyTokenTypeSchema = z.enum(
  ["read-only", "full-access", "role-based"],
  { message: "Token type must be one of: read-only, full-access, role-based" }
);

/**
 * Token duration options. "unlimited" means the key never expires.
 */
export const ExpiresInSchema = z.enum(["7d", "30d", "90d", "unlimited"], {
  message: "Expires in must be one of: 7d, 30d, 90d, unlimited",
});

/**
 * Why a key for an agent that would never end is refused, wherever it is
 * asked for: made (POST) or edited (PATCH). An agent's key always ends.
 */
export const AGENT_KEY_MUST_END =
  "A key for an agent must end: choose 7d, 30d or 90d, not unlimited";

/**
 * Validates the request body for POST /api/api-keys.
 *
 * Refinement rules:
 * - `roleId` is required when `tokenType === "role-based"`
 * - `roleId` must be absent (undefined) when `tokenType` is not "role-based"
 * - a key made for an agent (`forAgent: true`) always ends: never "unlimited"
 */
export const CreateApiKeySchema = z
  .object({
    /** Human-readable label, e.g. "Frontend App Key". */
    name: z
      .string()
      .min(1, "Name is required")
      .max(255, "Name must be 255 characters or less"),
    /** Optional documentation string for the key. */
    description: z.string().optional(),
    /** Determines how permissions are resolved on each request. */
    tokenType: ApiKeyTokenTypeSchema,
    /**
     * ID of the role whose permissions this key will use.
     * Required when tokenType is "role-based"; must be absent otherwise.
     */
    roleId: z.string().min(1, "Role ID is required").optional(),
    /** How long the key is valid for. "unlimited" = no expiry. */
    expiresIn: ExpiresInSchema,
    /**
     * Whether the key is made for an agent: its calls count as an agent's,
     * under the rules agents follow. Omitted, an ordinary key.
     */
    forAgent: z.boolean().optional(),
  })
  .superRefine((data, ctx) => {
    if (data.tokenType === "role-based" && !data.roleId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "A role must be selected for role-based token type",
        path: ["roleId"],
      });
    }
    if (data.tokenType !== "role-based" && data.roleId !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "roleId must not be provided for non-role-based token types",
        path: ["roleId"],
      });
    }
    // An agent's key always ends, as one an agent asks for does: a key that
    // never ends is never an agent's, whichever way it is made.
    if (data.forAgent === true && data.expiresIn === "unlimited") {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: AGENT_KEY_MUST_END,
        path: ["expiresIn"],
      });
    }
  });

/**
 * Validates the request body for PATCH /api/api-keys/:id.
 *
 * Only the name, the description and the agent mark may be updated. Token
 * type, role, and duration are immutable — revoke and recreate to change
 * them. `expiresIn` is read only so that asking an agent's key never to end
 * is refused (`AGENT_KEY_MUST_END`) rather than dropped in silence; it never
 * changes a key's duration.
 */
export const UpdateApiKeySchema = z.object({
  /** Updated human-readable label. Omit to leave unchanged. */
  name: z
    .string()
    .min(1, "Name cannot be empty")
    .max(255, "Name must be 255 characters or less")
    .optional(),
  /**
   * Updated documentation string.
   * - Omit (undefined) to leave unchanged.
   * - Pass null to explicitly clear the description.
   */
  description: z.string().nullable().optional(),
  /**
   * Mark the key as an agent's (`true`) or take the mark off (`false`).
   * Omit to leave it as it is.
   */
  forAgent: z.boolean().optional(),
  /**
   * Never changes the key's duration. "unlimited" for a key that is or is
   * being marked as an agent's is refused; any other value changes nothing.
   */
  expiresIn: ExpiresInSchema.optional(),
});

export type ApiKeyTokenTypeEnum = z.infer<typeof ApiKeyTokenTypeSchema>;
export type ExpiresInEnum = z.infer<typeof ExpiresInSchema>;
export type CreateApiKey = z.infer<typeof CreateApiKeySchema>;
export type UpdateApiKey = z.infer<typeof UpdateApiKeySchema>;
