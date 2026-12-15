"use client";

/**
 * The admin's Fonts page, at Page Builder → Fonts: the one Fonts screen the
 * builder opens over its Design panel, on a page of its own, for a site admin
 * who never opens the builder.
 *
 * It reads and writes through the same site-style client the editor does
 * (`useSiteStyle`, and the writers `SiteFontsScreen` owns), so a font added
 * here is in every font picker of the builder, and one added there is listed
 * here. The screen sits in the same Variables studio the Design panel wraps
 * it in, so it says where each font is used and sets the Body and Headings
 * fonts as the builder does. The page is registered for those who may change
 * the site's design (`update-site-style`), the same permission every font
 * route asks.
 *
 * @module admin/fonts/FontsPage
 */
import { useId, type JSX } from "react";

import { PageBuilderBreadcrumb } from "../page-breadcrumb";

import { SiteFontsTab } from "./fonts-tab";

/** The page's name, its heading and its breadcrumb's last step. */
const FONTS_PAGE_NAME = "Fonts";

/**
 * Page Builder → Fonts.
 *
 * @returns The page
 */
export function FontsPage(): JSX.Element {
  const heading = useId();
  return (
    <div className="min-h-[calc(100vh-4rem)] w-full max-w-full px-4 py-6 @sm/content:px-6 @sm/content:py-8 @2xl/content:px-8">
      <PageBuilderBreadcrumb page={FONTS_PAGE_NAME} />
      <div className="mb-6">
        <h1 id={heading} className="text-xl font-semibold tracking-tight">
          {FONTS_PAGE_NAME}
        </h1>
        <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
          The fonts your pages can use. The same screen opens in the builder
          from Design → Text, “Manage fonts…”.
        </p>
      </div>
      <SiteFontsTab labelledBy={heading} />
    </div>
  );
}
