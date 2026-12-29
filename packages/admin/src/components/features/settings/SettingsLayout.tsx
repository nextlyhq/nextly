"use client";

import { PageHeader } from "@nextlyhq/ui";
import type React from "react";

// From its own module: the shared barrel brings every shared component, forms and all, into each
// settings page that only shows a trail.
import {
  Breadcrumbs,
  type BreadcrumbItem,
} from "@admin/components/shared/breadcrumbs";
import { ROUTES } from "@admin/constants/routes";
import { useSettingsLanding } from "@admin/hooks/useSettingsLanding";
import { contentTrail } from "@admin/lib/navigation/content-trail-model";

interface SettingsLayoutProps {
  /** The page's name, rendered as its `h1`. */
  title: string;
  /** A sentence under the title. */
  description?: React.ReactNode;
  /**
   * This page's own crumb, last in the trail. Omitted for the settings root,
   * whose crumb would repeat the "Settings" link immediately before it.
   */
  crumb?: string;
  /**
   * The listing a create/edit page belongs under, placed between "Settings"
   * and this page's own crumb.
   */
  parentCrumb?: { label: string; href: string };
  /**
   * The heading of the Settings group the trail names before this page, for a
   * core page in a group plugins host pages in, so the trail reads as theirs
   * does (`HostedSettingsTrail`).
   */
  group?: string;
  actions?: React.ReactNode;
  children: React.ReactNode;
}

/**
 * A settings page's trail, by the one trail model: Settings, the heading of
 * the group a page a plugin hosts is listed under, the page's parent where it
 * has one, then the page; the settings root is Settings alone.
 */
function settingsTrailItems(
  crumb: string | undefined,
  parentCrumb: { label: string; href: string } | undefined,
  group?: string,
  settingsHref: string = ROUTES.SETTINGS
): BreadcrumbItem[] {
  const trail = contentTrail(
    {
      kind: "settings",
      settingsHref,
      ...(group === undefined ? {} : { group }),
      ...(parentCrumb ? { parent: parentCrumb } : {}),
      ...(crumb ? { current: crumb } : {}),
    },
    undefined
  );
  return [...trail.steps.map(step => ({ ...step })), { label: trail.current }];
}

/**
 * The trail of a page in a group plugins host pages in: a plugin's, drawn by
 * its host, or core's own there. Settings, the heading of the group the menu
 * lists it under, then the page, by the one trail model core's settings pages
 * are drawn by.
 *
 * Its Settings step leads where the rail's Settings entry lands this reader
 * (`useSettingsLanding`): a reader whose only grant is a hosted page's would
 * be turned away by General settings, and on a narrow bar that step is the
 * only way back.
 */
export function HostedSettingsTrail({
  group,
  label,
}: {
  /** The group's heading, as the Settings menu draws it. */
  group: string;
  /** The page's label, as the Settings menu lists it. */
  label: string;
}): React.JSX.Element {
  const settingsHref = useSettingsLanding();
  return (
    <Breadcrumbs
      items={settingsTrailItems(label, undefined, group, settingsHref)}
    />
  );
}

/**
 * The shared chrome for a settings page: its breadcrumb trail and its header.
 *
 * Each page DECLARES its own identity through props. It previously derived
 * every title, description and crumb here by matching `window.location.pathname`
 * against a chain of sixteen branches — so a page's name lived in a file the
 * page did not import, adding a route meant editing a foreign `if`, and a
 * plugin could not contribute a settings page at all because it cannot add a
 * branch to a chain it does not ship. Reading the URL also made the header
 * wrong for any page reachable at more than one path.
 *
 * The registry already made this call for the sidebar: a private route must
 * declare the rail section it belongs to, so a missing declaration is a compile
 * error rather than a page that silently highlights the wrong entry. This is
 * the same decision applied to the page's own name.
 *
 * What stays shared is the TRAIL, not the identity. Every settings page hangs
 * off Dashboard › Settings, so composing that here keeps one implementation of
 * it; a page supplying its whole breadcrumb array would put sixteen copies of
 * the same two links in the tree.
 */
export function SettingsLayout({
  title,
  description,
  crumb,
  parentCrumb,
  group,
  actions,
  children,
}: SettingsLayoutProps): React.JSX.Element {
  return (
    <div>
      <PageHeader
        title={title}
        description={description}
        actions={actions}
        breadcrumbs={
          group !== undefined && crumb !== undefined ? (
            <HostedSettingsTrail group={group} label={crumb} />
          ) : (
            <Breadcrumbs items={settingsTrailItems(crumb, parentCrumb)} />
          )
        }
      />

      <div className="pt-2">{children}</div>
    </div>
  );
}
