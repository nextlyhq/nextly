/**
 * Email Provider Default API Route Handler for Next.js
 *
 * Sets a specific email provider as the default. The previous default
 * provider is unset atomically in a transaction.
 * Re-export in your Next.js application at /api/email-providers/[id]/default.
 *
 * @example
 * ```typescript
 * // In your Next.js app: app/api/email-providers/[id]/default/route.ts
 * export { PATCH } from 'nextly/api/email-providers-default';
 * ```
 *
 * @module api/email-providers-default
 */

import { actorFromAuthContext } from "../auth/request-actor";
import { container } from "../di";
import { SYSTEM_WRITE_POLICY } from "../domains/auth/system-write-policy";
import { getCachedNextly } from "../init";
import { claimedWrite } from "../route-handler/request/session-write-checks";
import type { EmailProviderService } from "../services/email/email-provider-service";

import { respondAction } from "./response-shapes";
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
 * PATCH handler for setting an email provider as the default.
 *
 * Requires authentication. Unsets the previous default provider and sets
 * the specified provider as default in a single transaction.
 *
 * No request body required; the provider ID is in the URL path.
 *
 * Response Codes:
 * - 200 OK: Provider set as default successfully
 * - 401 Unauthorized: Authentication required
 * - 404 Not Found: Provider with ID does not exist
 * - 500 Internal Server Error: Operation failed
 *
 * Response: `{ "data": EmailProvider }`; updated provider with `isDefault:
 * true` and masked configuration.
 */
const handlePatch = withErrorHandler(
  async (request: Request, context: RouteContext): Promise<Response> => {
    // The permission check already RESOLVES the caller; this handler used to
    // discard it. These standalone handlers are a published surface an app may
    // mount instead of the catch-all dispatcher, so without the actor every
    // provider mutation through them recorded nothing -- the trail would have
    // covered one supported REST surface and not the other.
    const auth = await requireRouteAnyPermission(request, [
      ...SYSTEM_WRITE_POLICY.emailProviders.makeDefault.anyOf,
    ]);

    const { id } = await context.params;
    const service = await getEmailProviderService();

    const provider = await service.setDefault(id, actorFromAuthContext(auth));

    // Set-default is a non-CRUD mutation (no new resource, just a flag
    // flip). Match the dispatcher route's wire shape so REST + dispatcher
    // surfaces stay in lockstep.
    return respondAction("Default email provider updated.", { provider });
  }
);

/** `handlePatch`, asked the session-write checks first (`claimedWrite`). */
export const PATCH = claimedWrite(handlePatch);
