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
  "languages",
  "permissions",
  "plugin-emails",
  "webhooks",
  "workflows",
];
