/**
 * What a site does by default for its role, for each kind of outgoing
 * effect. The features that send ask here, through the role service, and
 * never read the environment themselves:
 *
 * | Role         | Email              | Webhooks           | Search                     |
 * | ------------ | ------------------ | ------------------ | -------------------------- |
 * | `local`      | to the log         | off                | `noindex`                  |
 * | `preview`    | to the log         | off                | `noindex`, no sitemap      |
 * | `staging`    | to one catch-all   | switched on one by one | `noindex`, no sitemap  |
 * | `production` | sent normally      | sent normally      | normal                     |
 *
 * Held mode is not here: a held site holds its sends whatever its role.
 *
 * @module domains/environments/defaults
 * @experimental
 */

import type { SiteRole } from "./role/roles";

/** Where email goes: the log, the one catch-all address, or as addressed. */
export type EmailDefault = "log" | "catch-all" | "normal";

/** Whether webhooks are sent: none, only those switched on here, or all. */
export type WebhookDefault = "off" | "one-by-one" | "normal";

/** What search engines are told: not to index, and no sitemap, or nothing. */
export type SearchDefault = "noindex" | "noindex-no-sitemap" | "normal";

/** A role's safety defaults. @experimental */
export interface SafetyDefaults {
  email: EmailDefault;
  webhooks: WebhookDefault;
  search: SearchDefault;
}

/** Each role's defaults, as the table above gives them. */
const SAFETY_DEFAULTS: Readonly<Record<SiteRole, Readonly<SafetyDefaults>>> =
  Object.freeze({
    local: Object.freeze({ email: "log", webhooks: "off", search: "noindex" }),
    preview: Object.freeze({
      email: "log",
      webhooks: "off",
      search: "noindex-no-sitemap",
    }),
    staging: Object.freeze({
      email: "catch-all",
      webhooks: "one-by-one",
      search: "noindex-no-sitemap",
    }),
    production: Object.freeze({
      email: "normal",
      webhooks: "normal",
      search: "normal",
    }),
  });

/**
 * The safety defaults of `role`, frozen.
 *
 * @experimental
 */
export function safetyDefaultsFor(role: SiteRole): Readonly<SafetyDefaults> {
  return SAFETY_DEFAULTS[role];
}
