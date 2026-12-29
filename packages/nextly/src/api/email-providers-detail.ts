/**
 * Email Providers Detail API Route Handlers for Next.js
 *
 * These route handlers can be re-exported in your Next.js application to provide
 * individual email provider management endpoints at /api/email-providers/[id].
 *
 * Services are auto-initialized on first request using environment variables:
 * - DB_DIALECT: Database dialect ("postgresql" | "mysql" | "sqlite")
 * - DATABASE_URL: Database connection string
 *
 * @example
 * ```typescript
 * // In your Next.js app: app/api/email-providers/[id]/route.ts
 * export { GET, PATCH, DELETE } from 'nextly/api/email-providers-detail';
 * ```
 *
 * Auth is the canonical route gate: a verified session or API key plus the
 * permission each handler names, the same model the dispatcher's catch-all
 * router enforces.
 *
 * @module api/email-providers-detail
 */

import { actorFromAuthContext } from "../auth/request-actor";
import { container } from "../di";
import {
  SYSTEM_READ_POLICY,
  SYSTEM_WRITE_POLICY,
} from "../domains/auth/system-write-policy";
import { getCachedNextly } from "../init";
import { claimedWrite } from "../route-handler/request/session-write-checks";
import type { EmailProviderService } from "../services/email/email-provider-service";

import { readJsonBody } from "./read-json-body";
import { respondAction, respondDoc, respondMutation } from "./response-shapes";
import { requireRouteAnyPermission } from "./route-auth";
import { withErrorHandler } from "./with-error-handler";

interface RouteContext {
  params: Promise<{ id: string }>;
}

async function getEmailProviderService(): Promise<EmailProviderService> {
  await getCachedNextly();
  return container.get<EmailProviderService>("emailProviderService");
}

/**
 * GET handler for retrieving a single email provider by ID.
 *
 * Requires authentication. Returns the provider with masked configuration
 * and its sending domain's status, the same document the catch-all router
 * serves the admin.
 *
 * Response Codes:
 * - 200 OK: Provider retrieved successfully
 * - 401 Unauthorized: Authentication required
 * - 404 Not Found: Provider with ID does not exist
 * - 500 Internal Server Error: Failed to fetch provider
 *
 * Response: `{ "data": EmailProvider }`
 */
export const GET = withErrorHandler(
  async (request: Request, context: RouteContext): Promise<Response> => {
    await requireRouteAnyPermission(request, [
      ...SYSTEM_READ_POLICY.emailProviders.read.anyOf,
    ]);

    const { id } = await context.params;
    const service = await getEmailProviderService();
    // One lookup, so the record and the domain status cannot describe
    // different saved states.
    const provider = await service.getProviderWithDomainStatus(id);

    return respondDoc(provider);
  }
);

/**
 * PATCH handler for updating an email provider.
 *
 * Requires authentication. Provider `type` cannot be changed after creation.
 * Configuration is re-encrypted before storage.
 *
 * Request Body (all fields optional):
 * - name: Display name
 * - fromEmail: From email address
 * - fromName: From display name
 * - configuration: Provider-specific config object
 * - unsetConfiguration: Configuration field names to remove
 * - isActive: Enable/disable provider
 *
 * Response Codes:
 * - 200 OK: Provider updated successfully
 * - 400 Bad Request: Invalid JSON body
 * - 401 Unauthorized: Authentication required
 * - 404 Not Found: Provider with ID does not exist
 * - 500 Internal Server Error: Update failed
 *
 * Response: `{ "data": EmailProvider }`; updated provider with masked
 * configuration.
 */
const handlePatch = withErrorHandler(
  async (request: Request, context: RouteContext): Promise<Response> => {
    // The permission check already RESOLVES the caller; this handler discarded
    // it. These standalone handlers are a published surface an app may mount
    // instead of the catch-all dispatcher, so without the actor every provider
    // mutation through them recorded nothing -- the trail would have covered
    // one supported REST surface and not the other.
    const auth = await requireRouteAnyPermission(request, [
      ...SYSTEM_WRITE_POLICY.emailProviders.update.anyOf,
    ]);

    const { id } = await context.params;
    const body = await readJsonBody<Record<string, unknown>>(request);

    // Selective copy: only forward fields the legacy handler accepted, so
    // unknown keys are silently ignored (matches the pre-migration contract).
    const updateData: Record<string, unknown> = {};
    if (body.name !== undefined) updateData.name = body.name;
    if (body.type !== undefined) updateData.type = body.type;
    if (body.fromEmail !== undefined) updateData.fromEmail = body.fromEmail;
    if (body.fromName !== undefined) updateData.fromName = body.fromName;
    if (body.configuration !== undefined)
      updateData.configuration = body.configuration;
    // Which fields the update CLEARS, carried beside the values it sets rather
    // than as a marker inside them: any in-band marker is a value some
    // provider's parser legitimately accepts. The service validates the shape
    // and rejects any name the provider does not declare.
    if (body.unsetConfiguration !== undefined)
      updateData.unsetConfiguration = body.unsetConfiguration;
    if (body.isActive !== undefined) updateData.isActive = body.isActive;

    const service = await getEmailProviderService();
    const provider = await service.updateProvider(
      id,
      updateData,
      actorFromAuthContext(auth)
    );

    return respondMutation("Email provider updated.", provider);
  }
);

/** `handlePatch`, asked the session-write checks first (`claimedWrite`). */
export const PATCH = claimedWrite(handlePatch);

/**
 * DELETE handler for removing an email provider.
 *
 * Requires authentication. Cannot delete the default provider; set another
 * provider as default first.
 *
 * Response Codes:
 * - 200 OK: Provider deleted successfully
 * - 401 Unauthorized: Authentication required
 * - 403 Forbidden: Cannot delete the default provider
 * - 404 Not Found: Provider with ID does not exist
 * - 500 Internal Server Error: Deletion failed
 *
 * Response: `{ "data": { "success": true } }`
 */
const handleDelete = withErrorHandler(
  async (request: Request, context: RouteContext): Promise<Response> => {
    // The permission check already RESOLVES the caller; this handler discarded
    // it. These standalone handlers are a published surface an app may mount
    // instead of the catch-all dispatcher, so without the actor every provider
    // mutation through them recorded nothing -- the trail would have covered
    // one supported REST surface and not the other.
    const auth = await requireRouteAnyPermission(request, [
      ...SYSTEM_WRITE_POLICY.emailProviders.delete.anyOf,
    ]);

    const { id } = await context.params;
    const service = await getEmailProviderService();

    await service.deleteProvider(id, actorFromAuthContext(auth));

    // Service returns void. Echo the deleted id (named `providerId` to
    // match the dispatcher route's wire shape) so the admin can prune
    // its local list without a follow-up fetch.
    return respondAction("Email provider deleted.", { providerId: id });
  }
);

/** `handleDelete`, asked the session-write checks first (`claimedWrite`). */
export const DELETE = claimedWrite(handleDelete);
