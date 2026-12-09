/**
 * What a site does by default in its environment, for each kind of outgoing
 * effect. The features that send ask here, through the environment service,
 * and never read the process's variables themselves:
 *
 * | Environment  | Email                     | Webhooks               | Search                |
 * | ------------ | ------------------------- | ---------------------- | --------------------- |
 * | `local`      | to the log                | off                    | `noindex`             |
 * | `staging`    | to the catch-all address  | switched on one by one | `noindex`, no sitemap |
 * | `production` | sent normally             | sent normally          | normal                |
 *
 * On staging every email goes to the one catch-all address (the test inbox),
 * the site's own staff's included, so a copy of production can't write to a
 * real person.
 *
 * Held mode is not here: a held site holds its sends whatever its environment.
 *
 * @module domains/environments/defaults
 * @experimental
 */

import type { SiteEnvironment } from "./environments";

/** Where email goes: the log, the one catch-all address, or as addressed. */
export type EmailDefault = "log" | "catch-all" | "normal";

/** Whether webhooks are sent: none, only those switched on here, or all. */
export type WebhookDefault = "off" | "one-by-one" | "normal";

/** What search engines are told: not to index, and no sitemap, or nothing. */
export type SearchDefault = "noindex" | "noindex-no-sitemap" | "normal";

/** An environment's safety defaults. @experimental */
export interface SafetyDefaults {
  email: EmailDefault;
  webhooks: WebhookDefault;
  search: SearchDefault;
}

/** Each environment's defaults, as the table above gives them. */
const SAFETY_DEFAULTS: Readonly<
  Record<SiteEnvironment, Readonly<SafetyDefaults>>
> = Object.freeze({
  local: Object.freeze({ email: "log", webhooks: "off", search: "noindex" }),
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
 * The safety defaults of `environment`, frozen.
 *
 * @experimental
 */
export function safetyDefaultsFor(
  environment: SiteEnvironment
): Readonly<SafetyDefaults> {
  return SAFETY_DEFAULTS[environment];
}
