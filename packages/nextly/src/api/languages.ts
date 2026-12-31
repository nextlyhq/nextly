/**
 * The site's content languages, through the API.
 *
 * `GET /api/languages` lists them, removed ones included, in the list envelope (`{ items, meta }`,
 * with `meta.lockedByConfig` saying whether the configuration locks them). With
 * `?defaultPreview=<code>` it says instead what making that language the default would touch, and
 * with `?content=1` how much content each language has, counted over what the caller may read.
 * `POST /api/languages` makes one change, named by `kind`, and answers with the list after it;
 * making another language the default must be `confirmed`. Reading needs the settings `read` or
 * `manage` permission, changing needs `update` or `manage`, as the rest of Settings does.
 *
 * @module api/languages
 */
import { z } from "zod";

import {
  type AuthContext,
  isErrorResponse,
  requireAnyPermission,
} from "../auth/middleware";
import { toNextlyAuthError } from "../auth/middleware/to-nextly-error";
import { actorFromAuthContext } from "../auth/request-actor";
import { container } from "../di";
import { MAX_ACTIVE_LANGUAGES } from "../domains/i18n/language-changes";
import type { LanguageSettingsService } from "../domains/i18n/services/language-settings-service";
import { getCachedNextly } from "../init";

import { PRIVATE_NO_STORE_HEADERS, readCaller } from "./authenticated-read";
import { readLanguageContent } from "./language-content";
import { readJsonBody } from "./read-json-body";
import {
  type PaginationMeta,
  respondData,
  respondList,
  respondMutation,
} from "./response-shapes";
import { withErrorHandler } from "./with-error-handler";
import { nextlyValidationFromZod } from "./zod-to-nextly-error";

async function languageSettings(): Promise<LanguageSettingsService> {
  await getCachedNextly();
  return container.get<LanguageSettingsService>("languageSettingsService");
}

const code = z.string().min(1).max(20);
const label = z.string().min(1).max(255);
const direction = z.enum(["ltr", "rtl"]);
const fallback = z.array(code).max(20);

/** One change, named by `kind`. Codes are checked further, and made canonical, by the service. */
const changeSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("add"),
    code,
    label,
    direction: direction.optional(),
    fallback: fallback.optional(),
  }),
  z.object({
    kind: z.literal("update"),
    code,
    label: label.optional(),
    direction: direction.optional(),
    fallback: fallback.optional(),
  }),
  z.object({
    kind: z.literal("reorder"),
    // As many as a site may have active, since a reorder names every one of them.
    codes: z.array(code).min(1).max(MAX_ACTIVE_LANGUAGES),
  }),
  z.object({ kind: z.literal("remove"), code }),
  // Confirmed explicitly: the admin has seen what the change touches (`?defaultPreview=`).
  z.object({ kind: z.literal("setDefault"), code, confirmed: z.literal(true) }),
]);

/**
 * Refuses a caller without `action` on settings, as the rest of Settings does, and answers who
 * the caller is.
 */
async function requireSettings(
  req: Request,
  action: "read" | "update"
): Promise<AuthContext> {
  const authResult = await requireAnyPermission(req, [
    { action, resource: "settings" },
  ]);
  if (isErrorResponse(authResult)) throw toNextlyAuthError(authResult);
  return authResult;
}

export const getLanguages = withErrorHandler(async (req: Request) => {
  const auth = await requireSettings(req, "read");
  const params = new URL(req.url).searchParams;
  // `?content=1`: how much content each language has, counted only over what the caller may read
  // (`readLanguageContent`); reading Settings opens the door, never more content than that.
  if (params.get("content") !== null) {
    await getCachedNextly();
    return respondData(
      { ...(await readLanguageContent(await readCaller(auth))) },
      { headers: PRIVATE_NO_STORE_HEADERS }
    );
  }
  const settings = await languageSettings();
  // `?defaultPreview=fr`: what making `fr` the default would touch, shown before it is confirmed.
  const preview = params.get("defaultPreview");
  if (preview !== null) {
    return respondData({ ...(await settings.previewDefaultChange(preview)) });
  }
  const { lockedByConfig, languages } = await settings.list();
  // The canonical list envelope, as every list endpoint answers. Not server-paginated (a site has
  // a handful of languages), so the meta is one page; whether the configuration locks the list is
  // a fact about the list as a whole, so it travels beside the page facts.
  const meta: PaginationMeta & { lockedByConfig: boolean } = {
    total: languages.length,
    page: 1,
    limit: languages.length,
    totalPages: 1,
    hasNext: false,
    hasPrev: false,
    lockedByConfig,
  };
  return respondList(languages, meta);
});

export const changeLanguages = withErrorHandler(async (req: Request) => {
  const auth = await requireSettings(req, "update");
  const parsed = changeSchema.safeParse(await readJsonBody(req));
  if (!parsed.success) throw nextlyValidationFromZod(parsed.error);
  // Who saved, for the change's activity row.
  const list = await (
    await languageSettings()
  ).change(parsed.data, actorFromAuthContext(auth));
  return respondMutation("Languages saved.", { ...list });
});
