/**
 * General Settings API Handler
 *
 * Handlers for the general settings singleton endpoint:
 *   GET  /api/nextly/general-settings  → retrieve current settings
 *   PATCH /api/nextly/general-settings → update settings
 *
 * Reading asks `read-settings` and updating `update-settings`.
 *
 * @module api/general-settings
 * @since 1.0.0
 */

import { z } from "zod";

import { isErrorResponse, requireAnyPermission } from "../auth/middleware";
import { toNextlyAuthError } from "../auth/middleware/to-nextly-error";
import { actorFromAuthContext } from "../auth/request-actor";
import { container } from "../di";
import {
  SYSTEM_READ_POLICY,
  SYSTEM_WRITE_POLICY,
} from "../domains/auth/system-write-policy";
import { NextlyError } from "../errors/nextly-error";
import { getCachedNextly } from "../init";
import { withTimezoneFormatting } from "../lib/date-formatting";
import type { GeneralSettingsService } from "../services/general-settings/general-settings-service";

import { respondData, respondMutation } from "./response-shapes";
import { withErrorHandler } from "./with-error-handler";
import { nextlyValidationFromZod } from "./zod-to-nextly-error";

async function getGeneralSettingsService(): Promise<GeneralSettingsService> {
  await getCachedNextly();
  return container.get<GeneralSettingsService>("generalSettingsService");
}

const updateSettingsSchema = z.object({
  applicationName: z.string().max(255).nullable().optional(),
  // `.url()` alone accepts any scheme the WHATWG parser does, `javascript:` and
  // `data:` included — and this value is concatenated into preview URLs the
  // admin assigns to `location.href`, where such a scheme executes rather than
  // navigates. The resolver refuses those too; this stops one being stored in
  // the first place, so a row written before that check existed is the only way
  // one can still be present.
  siteUrl: z
    .string()
    .url("Site URL must be a valid URL")
    .max(2048)
    .refine(
      value => {
        try {
          const { protocol } = new URL(value);
          return protocol === "http:" || protocol === "https:";
        } catch {
          return false;
        }
      },
      { message: "Site URL must start with http:// or https://" }
    )
    .nullable()
    .optional(),
  adminEmail: z
    .string()
    .email("Admin email must be a valid email address")
    .max(255)
    .nullable()
    .optional(),
  timezone: z.string().max(100).nullable().optional(),
  dateFormat: z.string().max(50).nullable().optional(),
  timeFormat: z.string().max(50).nullable().optional(),
  logoUrl: z
    .string()
    .url("Logo URL must be a valid URL")
    .max(2048)
    .nullable()
    .optional(),
});

/**
 * GET /api/nextly/general-settings
 *
 * Returns the current general settings.
 * Auth: read-settings permission.
 */
export const getGeneralSettings = withErrorHandler(async (req: Request) => {
  const authResult = await requireAnyPermission(req, [
    ...SYSTEM_READ_POLICY.settings.read.anyOf,
  ]);
  if (isErrorResponse(authResult)) throw toNextlyAuthError(authResult);

  const service = await getGeneralSettingsService();
  const settings = await service.getSettings();

  // The timezone wrapper rewrites timestamp fields in-place without
  // changing the body shape, so the bare-data wire format flows through
  // unchanged. Spread into a fresh literal so the named settings
  // interface satisfies the respondData `Record<string, unknown>` bound.
  return withTimezoneFormatting(respondData({ ...settings }));
});

/**
 * PATCH /api/nextly/general-settings
 *
 * Updates the general settings. All fields are optional.
 * Auth: update-settings permission.
 */
export const updateGeneralSettings = withErrorHandler(async (req: Request) => {
  const authResult = await requireAnyPermission(req, [
    ...SYSTEM_WRITE_POLICY.settings.update.anyOf,
  ]);
  if (isErrorResponse(authResult)) throw toNextlyAuthError(authResult);

  const text = await req.text();
  let body: unknown;
  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    throw NextlyError.validation({
      errors: [
        {
          path: "",
          code: "invalid_json",
          message: "Request body is not valid JSON.",
        },
      ],
    });
  }

  // Convert zod failures into the unified validation error so the wire shape
  // matches spec §10.2 (`error.publicData.errors[]`) instead of a single
  // legacy message. Service-level domain failures throw `NextlyError` already
  // and bubble untouched.
  const parsed = updateSettingsSchema.safeParse(body);
  if (!parsed.success) {
    throw nextlyValidationFromZod(parsed.error);
  }

  const service = await getGeneralSettingsService();
  // Who saved, for the change's activity row.
  const updated = await service.updateSettings(
    parsed.data,
    actorFromAuthContext(authResult)
  );

  // The settings row is the mutated `item` and the message powers the admin
  // toast. The timezone wrapper rewrites the nested settings fields in-place;
  // the `{ message, item }` envelope is preserved untouched because timestamp
  // normalization only walks values.
  return withTimezoneFormatting(
    respondMutation("General settings updated.", updated)
  );
});
