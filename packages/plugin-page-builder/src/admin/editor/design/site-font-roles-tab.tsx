"use client";

/**
 * The top of the Design panel's Type tab: the Body and Headings fonts, drawn
 * by the builder (`SiteFontRoles`) from the studio's variables, so a pick is
 * one variable edit the studio saves and undoes like any other, and from the
 * site's fonts the panel's Font controls read.
 *
 * @module @nextlyhq/plugin-page-builder/admin/editor/design/site-font-roles-tab
 */
import { FontChoicesContext, SiteFontRoles } from "@nextlyhq/builder/shell";
import { useContext, type JSX } from "react";

import { useDesignBrowse } from "./design-panel";
import { useVariablesStudio } from "./site-style-tokens-studio";

/** The Body and Headings fonts, inside the tokens studio's frame. */
export function FontRolesTab(): JSX.Element | null {
  const studio = useVariablesStudio();
  const fonts = useContext(FontChoicesContext);
  // The panel's folds and search: the section folds as the tab's other
  // groups do, and a search opens it.
  const { folds, search } = useDesignBrowse();
  if (studio === null) return null;
  // Drawn while the site's variables are still being read, or could not be:
  // the Fonts header and "Manage fonts…" show without the two rows, so the
  // Fonts screen stays in reach and has a link to hand focus back to.
  return (
    <SiteFontRoles
      tokens={studio.tokens}
      onChange={studio.onChange}
      readOnly={studio.readOnly ?? false}
      supplied={studio.supplied?.siteText}
      faces={fonts?.faces}
      fromCode={fonts?.fromCode ?? []}
      onManageFonts={fonts?.onManageFonts}
      folds={folds}
      searching={search.trim() !== ""}
    />
  );
}
