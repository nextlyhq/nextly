/**
 * User Field Definitions Reorder API Route Handler for Next.js
 *
 * Updates the sort order of user field definitions based on an array of
 * field IDs in the desired order. Re-export in your Next.js application
 * at /api/user-fields/reorder.
 *
 * @example
 * ```typescript
 * // In your Next.js app: app/api/user-fields/reorder/route.ts
 * export { PATCH } from 'nextly/api/user-fields-reorder';
 * ```
 *
 * @module api/user-fields-reorder
 */

import { z } from "zod";

import { actorFromAuthContext } from "../auth/request-actor";
import { container } from "../di";
import { SYSTEM_WRITE_POLICY } from "../domains/auth/system-write-policy";
import { NextlyError } from "../errors/nextly-error";
import { getCachedNextly } from "../init";
import type { UserFieldDefinitionService } from "../services/users/user-field-definition-service";
import { requireBuilderEnabled } from "../shared/builder-access";

import { respondAction } from "./response-shapes";
import { requireRouteAnyPermission } from "./route-auth";
import { withErrorHandler } from "./with-error-handler";
import { nextlyValidationFromZod } from "./zod-to-nextly-error";

async function getUserFieldDefinitionService(): Promise<UserFieldDefinitionService> {
  await getCachedNextly();
  return container.get<UserFieldDefinitionService>(
    "userFieldDefinitionService"
  );
}

const reorderSchema = z.object({
  fieldIds: z
    .array(z.string().min(1, "Field ID cannot be empty"))
    .min(1, "At least one field ID is required"),
});

/**
 * PATCH handler for reordering user field definitions.
 *
 * Requires authentication. Accepts an array of field IDs in the desired
 * display order. Each field's `sortOrder` is updated to match its position
 * in the array (0-indexed). Field IDs not in the array keep their current
 * sort order. The operation is atomic (uses a transaction).
 *
 * Request Body:
 * - fieldIds: Array of field definition IDs in desired order (required)
 *
 * Response Codes:
 * - 200 OK: Fields reordered successfully
 * - 400 Bad Request: Invalid input
 * - 401 Unauthorized: Authentication required
 * - 500 Internal Server Error: Reorder failed
 *
 * Response: `{ "data": UserFieldDefinition[] }`; the updated field list
 * in the new order.
 */
export const PATCH = withErrorHandler(
  async (request: Request): Promise<Response> => {
    // The definitions' order is part of them: refused wherever the schema
    // builder is off, as their other changes are.
    requireBuilderEnabled("reorder-user-fields");
    // Who is reordering them, for the activity row.
    const auth = await requireRouteAnyPermission(request, [
      ...SYSTEM_WRITE_POLICY.userFields.update.anyOf,
    ]);

    let raw: unknown;
    try {
      raw = await request.json();
    } catch {
      throw new NextlyError({
        code: "VALIDATION_ERROR",
        publicMessage: "Validation failed.",
        publicData: {
          errors: [
            {
              path: "",
              code: "invalid_json",
              message: "Request body is not valid JSON.",
            },
          ],
        },
        logContext: { reason: "invalid-json-body" },
      });
    }

    let validated: z.infer<typeof reorderSchema>;
    try {
      validated = reorderSchema.parse(raw);
    } catch (err) {
      if (err instanceof z.ZodError) throw nextlyValidationFromZod(err);
      throw err;
    }

    const service = await getUserFieldDefinitionService();
    const fields = await service.reorderFields(
      validated.fieldIds,
      actorFromAuthContext(auth)
    );

    // Reorder is a non-CRUD action. Echo the resulting field list so the
    // admin can refresh its sort order without a follow-up fetch.
    return respondAction("User fields reordered.", { fields });
  }
);
