/**
 * The emails plugins may send the site's owners, as Settings reads and
 * changes them through `/api/plugin-super-admin-emails`: every event each
 * running plugin declares, and whether the owners left it on.
 *
 * The route is owners only and session only, and a change must come from the
 * site's own pages, which a request the admin sends from its own origin is.
 *
 * @module services/pluginSuperAdminEmailsApi
 */

import { fetcher } from "../lib/api/fetcher";
import type { ListResponse, MutationResponse } from "../lib/api/response-types";

/** One event a plugin declares, as the route lists it. */
export interface PluginSuperAdminEmailSetting {
  /** The plugin's package name, which the change names it by. */
  plugin: string;
  /** The name the admin shows the plugin by. */
  pluginLabel: string;
  event: string;
  /** What happened, in the plugin's words. */
  label: string;
  /** Why owners must know, in the plugin's words. */
  why: string;
  /** How many of this event may go in 24 hours. */
  perDay: number;
  /** Whether the owners left it on. */
  enabled: boolean;
}

/** The one change the route takes. */
export interface PluginSuperAdminEmailChoice {
  plugin: string;
  event: string;
  enabled: boolean;
}

/** Every declared event, with whether it is on. */
export async function listPluginSuperAdminEmails(): Promise<
  PluginSuperAdminEmailSetting[]
> {
  const result = await fetcher<ListResponse<PluginSuperAdminEmailSetting>>(
    "/plugin-super-admin-emails",
    { cache: "no-store" },
    true
  );
  return result.items;
}

/** Turn one event off or back on: the event as it now stands. */
export async function setPluginSuperAdminEmail(
  choice: PluginSuperAdminEmailChoice
): Promise<PluginSuperAdminEmailSetting> {
  const result = await fetcher<MutationResponse<PluginSuperAdminEmailSetting>>(
    "/plugin-super-admin-emails",
    { method: "PATCH", body: JSON.stringify(choice) },
    true
  );
  return result.item;
}
