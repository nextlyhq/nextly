import type { JSX } from "react";

import { Breadcrumbs, type BreadcrumbItem } from "@admin/components/shared";
import { ROUTES } from "@admin/constants/routes";
import { useBranding } from "@admin/context/providers/BrandingProvider";
import { useSettingsLanding } from "@admin/hooks/useSettingsLanding";
import { buildersLanding } from "@admin/lib/permissions/authorization";

interface UserBreadcrumbsProps {
  /**
   * Current page in the user management flow
   */
  currentPage:
    | "list"
    | "create"
    | "edit"
    | "fields"
    | "fields-create"
    | "fields-edit";
}

/**
 * Page label mapping for breadcrumb display
 */
const PAGE_LABELS = {
  create: "Create User",
  edit: "Edit User",
  list: "Users",
  fields: "User fields",
  "fields-create": "Create Field",
  "fields-edit": "Edit Field",
} as const;

/**
 * UserBreadcrumbs Component
 *
 * Consistent breadcrumb navigation for user management pages.
 * Utilizes the shared Breadcrumbs component for unified styling.
 */
export function UserBreadcrumbs({
  currentPage,
}: UserBreadcrumbsProps): JSX.Element {
  const currentLabel = PAGE_LABELS[currentPage];

  // Users lives under the Settings section, so the trail nests under a
  // "Settings" parent crumb before the "Users" item. A users-only role can't
  // open the read-settings-guarded General page, so the crumb leads to the
  // first Settings page this reader can open, as the rail's Settings entry
  // does.
  const settingsHref = useSettingsLanding();
  // Linked only once the server has said the schema builder is on, as the
  // page's guard opens it on that answer alone.
  const workspace = useBranding();
  const builderOn = workspace?.showBuilder === true;
  const items: BreadcrumbItem[] = [
    { label: "Dashboard", href: ROUTES.DASHBOARD, isDashboard: true },
  ];

  // The user fields screens live under Builders, so their trail runs
  // Builders › User fields, and the create and edit screens add their own
  // crumb under User fields. Builders leads where the rail's Builders entry
  // does (`buildersLanding`: the user fields, for a reader who may not change
  // the schema), and User fields to its page, only where the schema builder
  // is on, as those pages are offered; elsewhere each is a plain label.
  if (
    currentPage === "fields" ||
    currentPage === "fields-create" ||
    currentPage === "fields-edit"
  ) {
    items.push({
      label: "Builders",
      href: builderOn ? buildersLanding(workspace ?? {}) : undefined,
    });
    if (currentPage === "fields") {
      items.push({ label: PAGE_LABELS.fields });
    } else {
      items.push({
        label: PAGE_LABELS.fields,
        href: builderOn ? ROUTES.USERS_FIELDS : undefined,
      });
      items.push({ label: currentLabel });
    }
    return <Breadcrumbs items={items} />;
  }

  items.push({ label: "Settings", href: settingsHref });
  if (currentPage === "list") {
    items.push({ label: "Users" });
  } else {
    items.push({ label: "Users", href: ROUTES.USERS });
    items.push({ label: currentLabel });
  }

  return <Breadcrumbs items={items} />;
}
