/**
 * Email Template Preview API Route Handler for Next.js
 *
 * Renders a template with sample data to preview the interpolated output.
 * Re-export in your Next.js application at /api/email-templates/[id]/preview.
 *
 * @example
 * ```typescript
 * // In your Next.js app: app/api/email-templates/[id]/preview/route.ts
 * export { POST } from 'nextly/api/email-templates-preview';
 * ```
 *
 * The rendered subject/html stay JSON-encoded inside `data` (no raw HTML
 * response; admin renders the preview in an iframe sandbox).
 *
 * @module api/email-templates-preview
 */

import { z } from "zod";

import { container } from "../di";
import { SYSTEM_WRITE_POLICY } from "../domains/auth/system-write-policy";
import { getCachedNextly } from "../init";
import { claimedWrite } from "../route-handler/request/session-write-checks";
import type { EmailTemplateService } from "../services/email/email-template-service";

import { readJsonBody } from "./read-json-body";
import { respondData } from "./response-shapes";
import { requireRouteAnyPermission } from "./route-auth";
import { withErrorHandler } from "./with-error-handler";
import { nextlyValidationFromZod } from "./zod-to-nextly-error";

interface RouteContext {
  params: Promise<{ id: string }>;
}

async function getEmailTemplateService(): Promise<EmailTemplateService> {
  await getCachedNextly();
  return container.get<EmailTemplateService>("emailTemplateService");
}

const previewSchema = z.object({
  data: z.record(z.string(), z.unknown()),
});

/**
 * POST handler for previewing an email template with sample data.
 *
 * Renders the template by replacing `{{variable}}` placeholders with values
 * from the provided `data` object. Supports dot-notation for nested values
 * (e.g., `{{user.name}}`). HTML-escapes interpolated values by default.
 * Wraps with shared layout (header/footer) when the template has
 * `useLayout: true`.
 *
 * Requires authentication.
 *
 * Request Body:
 * - data: Object with key-value pairs for variable interpolation (required)
 *
 * Response Codes:
 * - 200 OK: Preview rendered successfully
 * - 400 Bad Request: Invalid input
 * - 401 Unauthorized: Authentication required
 * - 404 Not Found: Template with ID does not exist
 * - 500 Internal Server Error: Preview failed
 *
 * Response: `{ "data": { "subject": string, "html": string } }`
 */
const handlePost = withErrorHandler(
  async (request: Request, context: RouteContext): Promise<Response> => {
    await requireRouteAnyPermission(request, [
      ...SYSTEM_WRITE_POLICY.emailTemplates.preview.anyOf,
    ]);

    const { id } = await context.params;
    const service = await getEmailTemplateService();

    const body = await readJsonBody(request);

    let validated: z.infer<typeof previewSchema>;
    try {
      validated = previewSchema.parse(body);
    } catch (err) {
      if (err instanceof z.ZodError) throw nextlyValidationFromZod(err);
      throw err;
    }

    const preview = await service.previewTemplate(id, validated.data);

    // Preview is a structured value (subject + html); ship it bare via
    // respondData for the non-CRUD read shape.
    return respondData(preview);
  }
);

/** `handlePost`, asked the session-write checks first (`claimedWrite`). */
export const POST = claimedWrite(handlePost);
