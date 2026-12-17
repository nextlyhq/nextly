/**
 * Whether the site lets words have a colour that is not one of its own: off
 * until someone who may manage the site turns it on.
 *
 * Kept as a row of the plugin's options table, "on" or "off". A site that has
 * never said has no row and is off. One that turned it off says so, so an
 * archive carries the choice either way.
 * It says what an author is offered, not what is kept: words that already have
 * a colour of their own keep it either way.
 *
 * @module custom-word-colours
 */
import {
  NextlyError,
  respondDoc,
  respondMutation,
  type PluginRoute,
  type PluginRouteContext,
} from "@nextlyhq/plugin-sdk";
import { eq } from "@nextlyhq/plugin-sdk/db";
import {
  isUniqueViolation,
  type PluginDatabase,
} from "@nextlyhq/plugin-sdk/schema";
import { z } from "nextly/zod";

import {
  WORD_COLOURS_ROUTE_PATH,
  type SiteWordColours,
} from "./library-contract";
import { siteOptions } from "./schema/tables";
import { readSiteOption } from "./site-option-read";
import { MANAGE_SITE_PERMISSION } from "./site-settings";

/** The option row that says whether the site allows them. */
export const CUSTOM_WORD_COLOURS_OPTION = "custom-word-colours";

/** The row's value while the site allows them, and once it has stopped. */
const ON = "on";
const OFF = "off";

const SettingBody = z.strictObject({ customWordColours: z.boolean() });

/** Whether the site allows them now. */
export async function readCustomWordColours(
  db: Pick<PluginDatabase, "select" | "table">
): Promise<boolean> {
  return (await readSiteOption(db, CUSTOM_WORD_COLOURS_OPTION)) === ON;
}

/** Allow them, or stop. Saying what already stands changes nothing. */
async function writeCustomWordColours(
  { db, dialect }: Pick<PluginRouteContext, "db" | "dialect">,
  allowed: boolean
): Promise<void> {
  const value = allowed ? ON : OFF;
  const named = eq(db.table(siteOptions).name, CUSTOM_WORD_COLOURS_OPTION);
  if ((await db.update(siteOptions, { value }).where(named)) > 0) return;
  try {
    await db.insert(siteOptions, { name: CUSTOM_WORD_COLOURS_OPTION, value });
  } catch (error) {
    if (!isUniqueViolation(dialect, error)) throw error;
    // Said by another save at the same moment: this one is the later.
    await db.update(siteOptions, { value }).where(named);
  }
}

/**
 * Save the setting as the body says. Authorized by the route's declared
 * permission before this runs.
 */
async function saveCustomWordColours(
  req: Request,
  ctx: Pick<PluginRouteContext, "db" | "dialect">
): Promise<Response> {
  let raw: unknown;
  try {
    raw = JSON.parse(await req.text()) as unknown;
  } catch {
    raw = undefined;
  }
  const parsed = SettingBody.safeParse(raw);
  if (!parsed.success) {
    throw NextlyError.validation({
      errors: [
        {
          path: "customWordColours",
          code: "INVALID_VALUE",
          message: "Say whether custom colors are allowed: true or false.",
        },
      ],
    });
  }
  const { customWordColours } = parsed.data;
  await writeCustomWordColours(ctx, customWordColours);
  return respondMutation<SiteWordColours>("The settings were saved.", {
    customWordColours,
  });
}

/**
 * Settings' read of the setting and its save, each for those who may manage
 * the site. The editor asks neither: what its author may do is the capability
 * read's answer, so a right added to that answer never changes what Settings
 * shows as saved.
 */
export function customWordColoursRoutes(): PluginRoute[] {
  return [
    {
      method: "GET",
      path: WORD_COLOURS_ROUTE_PATH,
      requiredPermission: MANAGE_SITE_PERMISSION,
      handler: async (_req, ctx) =>
        respondDoc<SiteWordColours>({
          customWordColours: await readCustomWordColours(ctx.db),
        }),
    },
    {
      method: "PUT",
      path: WORD_COLOURS_ROUTE_PATH,
      requiredPermission: MANAGE_SITE_PERMISSION,
      handler: saveCustomWordColours,
    },
  ];
}
