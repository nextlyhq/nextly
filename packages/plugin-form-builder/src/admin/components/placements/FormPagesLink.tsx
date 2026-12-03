"use client";

/**
 * "Used on 2 pages" in the form editor's bar: a quiet link that opens the
 * list of pages the form is on, each with whether it is published and a way
 * to open it. Nothing is drawn while the count loads, for a form on no page,
 * or on a site without the page builder.
 *
 * @module admin/components/placements/FormPagesLink
 */
import {
  Badge,
  Button,
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@nextlyhq/ui";
import { FileText } from "lucide-react";
import type { JSX } from "react";

import { followWithinAdmin } from "../editor/form-editor-address";

import {
  pagesPhrase,
  placementCount,
  type FormPlacements,
  type PlacedPage,
} from "./form-placements";

/** Where a placed page opens in the admin. */
function pageHref(page: PlacedPage): string {
  return `/admin/collections/${encodeURIComponent(page.collection)}/${encodeURIComponent(page.id ?? "")}`;
}

export interface FormPagesLinkProps {
  placements: FormPlacements | undefined;
}

export function FormPagesLink({
  placements,
}: FormPagesLinkProps): JSX.Element | null {
  if (placements === undefined) return null;
  const count = placementCount(placements);
  if (count === 0) return null;
  const label = `Used on ${pagesPhrase(count, placements.complete)}`;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="hidden gap-1.5 px-2 md:inline-flex"
        >
          <FileText aria-hidden="true" className="size-4" />
          {label}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 p-0">
        <p className="border-b border-border px-3 py-2 text-sm font-medium">
          {label}
        </p>
        <ul className="max-h-72 overflow-y-auto py-1">
          {placements.pages.map(page => {
            const href = pageHref(page);
            return (
              <li key={`${page.collection}/${page.id ?? ""}`}>
                <a
                  href={href}
                  onClick={event => followWithinAdmin(event, href)}
                  className="flex items-center justify-between gap-3 px-3 py-2 text-sm hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
                >
                  <span className="min-w-0 truncate">{page.title}</span>
                  <Badge variant="outline" className="shrink-0">
                    {page.published ? "Published" : "Draft"}
                  </Badge>
                </a>
              </li>
            );
          })}
        </ul>
        {placements.hidden > 0 ? (
          <p className="border-t border-border px-3 py-2 text-xs text-muted-foreground">
            {placements.hidden === 1
              ? "And 1 more page you can't open."
              : `And ${placements.hidden} more pages you can't open.`}
          </p>
        ) : null}
        {placements.complete ? null : (
          <p className="border-t border-border px-3 py-2 text-xs text-muted-foreground">
            {"Still counting the site's older pages, so there may be more."}
          </p>
        )}
      </PopoverContent>
    </Popover>
  );
}
