"use client";

/**
 * "Site default" beside the name of the site's default header and default
 * footer on the Components list, so the list says which header and footer
 * every page draws unless it chooses its own.
 *
 * Read from the site's own choice (`/site/parts`), the one Settings › General
 * shows and saves, so the mark moves as soon as another default is saved
 * there. That read asks the site permission, as Settings does; a reader
 * without it, or a read that fails, sees no mark rather than a wrong one.
 *
 * @module admin/components-list/SiteDefaultMark
 */
import { PAGE_PART_WORDS } from "@nextlyhq/builder";
import { Badge } from "@nextlyhq/ui";
import type { JSX } from "react";

import type { SitePartChoice } from "../../library-contract";
import { useSiteParts } from "../settings/site-parts-client";

/**
 * What {@link SiteDefaultMark} receives, as a declared column's cell: the row
 * as the list read it. Exported so an app's generated component map, which
 * holds the registered cell, can name its props.
 *
 * @experimental New public surface: its shape may change before it is marked
 * stable.
 */
export interface SiteDefaultMarkProps {
  readonly row: Readonly<Record<string, unknown>>;
}

/** The component a part's choice names, or none for None or no choice. */
function chosenId(choice: SitePartChoice | null | undefined): string | null {
  return choice?.kind === "component" ? choice.id : null;
}

/** The mark on the site's default header's and footer's rows; nothing on any other. */
export function SiteDefaultMark({
  row,
}: SiteDefaultMarkProps): JSX.Element | null {
  const parts = useSiteParts().data;
  if (parts === undefined) return null;
  const id = String(row.id);
  const isDefault =
    chosenId(parts.header) === id || chosenId(parts.footer) === id;
  if (!isDefault) return null;
  return <Badge variant="outline">{PAGE_PART_WORDS.siteDefault}</Badge>;
}
