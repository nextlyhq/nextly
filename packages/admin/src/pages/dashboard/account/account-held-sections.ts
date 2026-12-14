/**
 * The account page's sections whose content is built elsewhere: changing
 * the password, and the person's notification settings.
 *
 * Each is a held place. The page draws a section here, under its heading,
 * only once its content is set, so the page never shows a heading with
 * nothing under it. Setting one is a one-line change in this file.
 *
 * @module pages/dashboard/account/account-held-sections
 */
import type { ComponentType } from "react";

import { NotificationSettingsSection } from "@admin/components/features/notifications/settings/NotificationSettingsSection";

import { AccountPasswordSection } from "./AccountPasswordSection";

/** The content of each held section, or `null` while it has none. */
export interface AccountHeldSections {
  /** Changing one's own password, drawn after Profile. */
  password: ComponentType | null;
  /** The person's notification settings, drawn last. */
  notifications: ComponentType | null;
}

/** What the account page draws in its held places today. */
export const ACCOUNT_HELD_SECTIONS: AccountHeldSections = {
  password: AccountPasswordSection,
  notifications: NotificationSettingsSection,
};
