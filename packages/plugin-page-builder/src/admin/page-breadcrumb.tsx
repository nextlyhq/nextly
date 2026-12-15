"use client";

/**
 * The breadcrumb of the Page Builder's own admin pages (Fonts, Settings,
 * Connected fields to fix): the admin's own trail, drawn in its top bar as
 * every list and document draws its trail, starting at "Page Builder" and
 * linking to the overview.
 *
 * The admin starts the trail of the collections the plugin's own menu entry
 * lists (Components, Sections, Collection templates) at that same step,
 * named by the plugin's label and linking where its entry opens, so the
 * plugin's pages, lists and documents share one parent.
 *
 * @module admin/page-breadcrumb
 */
import { Breadcrumbs } from "@nextlyhq/plugin-sdk/admin";
import type { JSX } from "react";

import { OVERVIEW_PAGE_HREF, PAGE_BUILDER_LABEL } from "../overview/contract";

/**
 * The trail to one of the plugin's pages.
 *
 * @param props.page - The page's own name, the trail's last step
 * @returns The breadcrumb
 */
export function PageBuilderBreadcrumb({ page }: { page: string }): JSX.Element {
  return (
    <Breadcrumbs
      items={[
        { label: PAGE_BUILDER_LABEL, href: OVERVIEW_PAGE_HREF },
        { label: page },
      ]}
    />
  );
}
