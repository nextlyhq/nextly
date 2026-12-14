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
  /**
   * The start of each person's key for the highest site notice version they
   * dismissed: one row per person (`usage.noticeSeen.<user id>`), so two
   * people dismissing at once never write the same row. A deleted person's
   * row is left in place: an opaque id and a number, read by no one.
   */
  noticeSeenPrefix: "usage.noticeSeen.",
  /**
   * The site notice version in force when the site was first started with no
   * administrator: its first administrator chose the switch on the setup
   * screen under that version, so only a later one is news to its people.
   */
  noticeBaseline: "usage.noticeBaseline",
  /**
   * The milestones the site has passed: when each passed and whether it was
   * sent (`milestones`). Started once, by the first start of the release
   * that sends them.
   */
  milestones: "usage.milestones",
  /**
   * The day of the last daily summary and what it said, with the claim that
   * keeps two servers from both sending one that day (`summary`).
   */
  lastSummary: "usage.lastSummary",
} as const satisfies Record<string, `usage.${string}`>;
