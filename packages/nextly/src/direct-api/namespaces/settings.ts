/**
 * Direct API: the site's settings, read and changed as the settings screen's
 * own route reads and changes them.
 *
 * Each call asks what that route asks of its caller first, before anything is
 * read or written: reading needs `read-settings` and changing needs
 * `update-settings`, refused as FORBIDDEN otherwise, and a trusted instance
 * (`overrideAccess: true`) is not asked. A change is parsed by the one schema
 * every door parses one with (`settingsUpdateSchema`), and saved by the
 * settings service, which records it in the activity log under the caller.
 *
 * @module direct-api/namespaces/settings
 * @experimental
 */
import { nextlyValidationFromZod } from "../../api/zod-to-nextly-error";
import {
  SYSTEM_READ_POLICY,
  SYSTEM_WRITE_POLICY,
} from "../../domains/auth/system-write-policy";
import type { GeneralSettingsRecord } from "../../schemas/site-settings/types";
import type { GeneralSettingsService } from "../../services/general-settings/general-settings-service";
import {
  settingsUpdateSchema,
  type SettingsUpdate,
} from "../../services/general-settings/settings-update";
import type { DirectAPIConfig } from "../types/shared";

import type { NextlyContext } from "./context";
import { checkRead, checkWrite, directApiActor } from "./helpers";

/**
 * The site's settings a person may set, each as stored: `null` where it was
 * never set.
 *
 * @experimental
 */
export type SiteSettings = {
  readonly [K in keyof SettingsUpdate]-?: string | null;
};

/** Arguments for `settings.get`. @experimental */
export type GetSettingsArgs = DirectAPIConfig;

/** Arguments for `settings.update`: the change, each setting optional. @experimental */
export interface UpdateSettingsArgs extends DirectAPIConfig {
  data: Partial<SettingsUpdate>;
}

/** The site's settings, read and changed as the caller. @experimental */
export interface SettingsNamespace {
  /** The settings a person may set, as stored now. */
  get(args?: GetSettingsArgs): Promise<SiteSettings>;
  /** Change the settings `data` names, and answer them all as they stand after. */
  update(args: UpdateSettingsArgs): Promise<{ item: SiteSettings }>;
}

/**
 * Only the settings a person may set, from the stored record: each named, so a
 * setting added to the schema without being read here fails to compile.
 */
function settableOf(record: GeneralSettingsRecord): SiteSettings {
  return {
    applicationName: record.applicationName,
    siteUrl: record.siteUrl,
    adminEmail: record.adminEmail,
    timezone: record.timezone,
    dateFormat: record.dateFormat,
    timeFormat: record.timeFormat,
    logoUrl: record.logoUrl,
  };
}

/**
 * The settings namespace. `service` answers the settings service, asked at
 * each call so a namespace made before the site's services exist still reads
 * the site's own.
 *
 * @experimental
 */
export function createSettingsNamespace(
  ctx: Pick<NextlyContext, "defaultConfig">,
  service: () => GeneralSettingsService
): SettingsNamespace {
  return {
    async get(args: GetSettingsArgs = {}) {
      await checkRead(
        ctx.defaultConfig,
        args,
        SYSTEM_READ_POLICY.settings.read
      );
      // Fresh, so a read right after a change made elsewhere sees it.
      return settableOf(await service().getSettings({ fresh: true }));
    },
    async update(args: UpdateSettingsArgs) {
      // Asked before the change is parsed: a caller who may not change the
      // settings learns nothing of what a valid change would be.
      await checkWrite(
        ctx.defaultConfig,
        args,
        SYSTEM_WRITE_POLICY.settings.update
      );
      const parsed = settingsUpdateSchema.safeParse(args.data);
      if (!parsed.success) throw nextlyValidationFromZod(parsed.error);
      const record = await service().updateSettings(
        parsed.data,
        // Who changed them, for the change's activity row.
        directApiActor(ctx.defaultConfig, args) ?? null
      );
      return { item: settableOf(record) };
    },
  };
}
