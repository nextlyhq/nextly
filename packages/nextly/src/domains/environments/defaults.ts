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
 * A site's config may change a local or staging site's email and webhook
 * defaults to send normally (`admin.environment.defaults`), reviewed with the
 * code: the environment service answers the defaults with those changes
 * merged, and every change shows on Settings › Environments and in System
 * health. Search follows the deploy alone (`deploy`).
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
 * The defaults a site's config may change: email and webhooks, which the
 * site's own process sends. Search is not among them: what search engines are
 * told is decided from the deploy alone, before Nextly starts and without its
 * config (`deploy`), by the Proxy and the robots and sitemap helpers.
 *
 * @experimental
 */
export const CHANGEABLE_DEFAULT_KINDS: readonly ChangeableDefault[] =
  Object.freeze(["email", "webhooks"]);

/** A default a site's config may change. @experimental */
export type ChangeableDefault = Exclude<keyof SafetyDefaults, "search">;

/** The environments whose defaults a site's config may change: all but production. @experimental */
export type ChangeableEnvironment = Exclude<SiteEnvironment, "production">;

/**
 * A site's config changing an environment's email and webhook defaults: each
 * named default sent normally, as production sends it. Only `"normal"`: a
 * team that needs real email on staging says so here, and the safer
 * direction needs no config (a staging site with no catch-all address writes
 * its email to the log, and one with no webhook switched on sends none).
 *
 * @experimental
 */
export type SafetyDefaultOverrides = {
  readonly [E in ChangeableEnvironment]?: {
    readonly [K in ChangeableDefault]?: "normal";
  };
};

/**
 * The safety defaults of `environment`, frozen, with the changes `overrides`
 * (the site's config) makes to that environment's merged in. Production's
 * are never changed: it sends normally already.
 *
 * @experimental
 */
export function safetyDefaultsFor(
  environment: SiteEnvironment,
  overrides?: SafetyDefaultOverrides
): Readonly<SafetyDefaults> {
  const own = SAFETY_DEFAULTS[environment];
  const changes =
    environment === "production" ? undefined : overrides?.[environment];
  if (changes === undefined) return own;
  return Object.freeze({
    email: changes.email ?? own.email,
    webhooks: changes.webhooks ?? own.webhooks,
    search: own.search,
  });
}

/**
 * Which of `defaults` differ from `environment`'s own, in the order the admin
 * lists them: the defaults the site's config changed (only email and
 * webhooks can be). Derived from the
 * defaults in effect, so what is shown as changed is what the features
 * follow.
 *
 * @experimental
 */
export function changedSafetyDefaults(
  environment: SiteEnvironment,
  defaults: Readonly<SafetyDefaults>
): ChangeableDefault[] {
  const own = SAFETY_DEFAULTS[environment];
  return CHANGEABLE_DEFAULT_KINDS.filter(kind => defaults[kind] !== own[kind]);
}
