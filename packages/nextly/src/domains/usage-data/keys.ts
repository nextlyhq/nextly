/**
 * The `nextly_meta` keys a site's usage data keeps, all under `usage.`.
 *
 * Each belongs to the site rather than to its content: a whole-database dump
 * and restore keeps them, so a copy keeps its site ID, and an export, an
 * import or a site-to-site copy of content never carries them
 * (`domains/meta/site-own-keys`). The `usage.` prefix is what makes them the
 * site's own, so a key added here later is covered without being listed again.
 *
 * @module domains/usage-data/keys
 * @experimental
 */

/** Every `usage.` key, by what it holds. */
export const USAGE_META_KEYS = {
  /** The site's random ID, made by its first start and kept. */
  siteId: "usage.siteId",
  /** The install ID the installer wrote into the project, kept by the first start that finds it. */
  installId: "usage.installId",
  /** The "Share anonymous usage data" switch, with when and how it last changed. */
  enabled: "usage.enabled",
} as const satisfies Record<string, `usage.${string}`>;
