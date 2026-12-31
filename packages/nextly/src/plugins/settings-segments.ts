/**
 * The address segments the admin's own Settings pages use after
 * `/admin/settings/`: a group a plugin hosts pages in may not take one, or
 * its pages would sit at, or beside, a core page's address.
 *
 * One list, read by start-up, which refuses such a group naming its plugin,
 * and by the admin, which never routes a plugin's page under one. The
 * admin's route table is held to it by a test, so a Settings address added
 * there is added here too. Its own module, importing nothing, so the admin
 * reads it without the boot checks' modules.
 *
 * A segment a removed core page used stays on the list: its old addresses,
 * bookmarked or linked from elsewhere, then resolve to Not found, as they
 * did, rather than to the page saying a plugin is needed, and no plugin can
 * later take an address that once meant something else.
 *
 * @module plugins/settings-segments
 * @experimental
 */
export const CORE_SETTINGS_SEGMENTS: readonly string[] = [
  "activity-log",
  "api-keys",
  "background-jobs",
  "email",
  "email-providers",
  "email-templates",
  "environments",
  // The removed Image Sizes screen's, kept so its old addresses stay Not found.
  "image-sizes",
  "languages",
  "permissions",
  "plugin-emails",
  "webhooks",
  "workflows",
];

/**
 * The addresses of core's own pages in a Settings group plugins host pages
 * in too: core's AI access page sits in the "ai" group, which stays open to
 * plugins, so its first segment is not in {@link CORE_SETTINGS_SEGMENTS} and
 * the one address is kept instead. Start-up refuses a plugin's page at one,
 * and the admin never routes one there.
 *
 * @experimental
 */
export const CORE_PAGES_IN_SHARED_GROUPS: readonly string[] = [
  "/admin/settings/ai/access",
];
