/**
 * What a change to the site's settings may hold: the settings a person may
 * set, each with the checks its value must pass. The one schema every door
 * that writes them parses a change with, so a value one door refuses is never
 * stored through another.
 *
 * @module services/general-settings/settings-update
 * @experimental
 */
import { z } from "zod";

/**
 * A change to the site's settings: any of the settings a person may set, each
 * optional, `null` clearing it. A key that is none of these is dropped, as the
 * settings screen's own route has always dropped one.
 *
 * @experimental
 */
export const settingsUpdateSchema = z.object({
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

/** A change to the site's settings, as parsed. @experimental */
export type SettingsUpdate = z.output<typeof settingsUpdateSchema>;

/** Each setting a person may set, by name. @experimental */
export const SETTABLE_SETTINGS = Object.freeze(
  Object.keys(settingsUpdateSchema.shape) as Array<keyof SettingsUpdate>
);
