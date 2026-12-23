/**
 * Where the person's notification settings are: the Notifications section of
 * Account settings, by its anchor. One address for every link to it.
 *
 * @module components/features/notifications/settings/notification-settings-href
 */
import { ROUTES } from "@admin/constants/routes";

/** The section's anchor: the id the section gives itself, and links name. */
export const NOTIFICATIONS_ANCHOR = "notifications";

export const NOTIFICATION_SETTINGS_HREF = `${ROUTES.ACCOUNT}#${NOTIFICATIONS_ANCHOR}`;
