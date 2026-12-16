/**
 * Which site notice version is in force: the one the people who may change a
 * site's usage data switch are told about once, in the admin.
 *
 * The catalog raises its site notice version whenever it adds an event or a
 * property a site sends. But a notice saying "this site now shares" is only
 * true once the site really sends, so the version is in force only while
 * {@link SITE_SENDS_USAGE_DATA} is on; until then it is 0 and no one is told
 * anything.
 *
 * A module of its own, so tests can set the version in force without
 * changing the catalog.
 *
 * @module domains/usage-data/notice-version
 * @experimental
 */

/**
 * Whether this release sends a site's usage data: its milestones and its
 * daily summary (`site-sends`). On from the release that starts sending, so
 * the notice and the sending arrive together; one value for both, so neither
 * can come without the other.
 */
const SITE_SENDS_USAGE_DATA: boolean = true;

/**
 * Whether this release sends a site's usage data, as above.
 *
 * @experimental
 */
export function siteSendsUsageData(): boolean {
  return SITE_SENDS_USAGE_DATA;
}

/**
 * The site notice version in force: the catalog's, while the site sends
 * (`sends`, this release's {@link SITE_SENDS_USAGE_DATA} by default), else 0.
 *
 * The usage-data package is loaded only once the version is asked and the
 * site sends, never with this module, so the request handler's own module
 * graph does not grow by it.
 *
 * @experimental
 */
export async function siteNoticeVersionInForce(
  sends: boolean = SITE_SENDS_USAGE_DATA
): Promise<number> {
  if (!sends) return 0;
  const { SITE_NOTICE_VERSION } = await import("@nextlyhq/telemetry");
  return SITE_NOTICE_VERSION;
}
