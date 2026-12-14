"use client";

/**
 * "Used on 2 pages" in the form editor's bar: a quiet link that opens the
 * list of pages the form is on, each with whether it is published and a way
 * to open it, and any header & footer set placing it, listed apart. Nothing
 * is drawn while the count loads, for a form placed nowhere, or on a site
 * without the page builder.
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
import { useId, type JSX } from "react";

import { followWithinAdmin } from "../editor/form-editor-address";

import {
  compactUsedOnLabel,
  isPlaced,
  usedOnLabel,
  type FormPlacements,
  type PlacedPage,
  type PlacedSet,
} from "./form-placements";

/** Where a placed page opens in the admin: an entry, or a Single's editor. */
function pageHref(page: PlacedPage): string {
  if (page.single === true) {
    return `/admin/singles/${encodeURIComponent(page.collection)}`;
  }
  return `/admin/collections/${encodeURIComponent(page.collection)}/${encodeURIComponent(page.id ?? "")}`;
}

/** One row of the list: a title, its badges, and where it opens. */
function PlacementRow({
  href,
  title,
  badges,
}: {
  href: string;
  title: string;
  badges: readonly string[];
}): JSX.Element {
  return (
    <li>
      <a
        href={href}
        onClick={event => followWithinAdmin(event, href)}
        className="flex items-center justify-between gap-3 px-3 py-2 text-sm hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
      >
        <span className="min-w-0 truncate">{title}</span>
        <span className="flex shrink-0 gap-1">
          {badges.map(badge => (
            <Badge key={badge} variant="outline">
              {badge}
            </Badge>
          ))}
        </span>
      </a>
    </li>
  );
}

/** A set's badges: the site default first, then whether it is live. */
function setBadges(set: PlacedSet): string[] {
  return [
    ...(set.siteDefault === true ? ["Site default"] : []),
    set.published ? "Published" : "Draft",
  ];
}

/** "And 1 more page you can't open.", with any sets beside the pages. */
function hiddenNote(placements: FormPlacements): string | null {
  const parts = [
    ...(placements.hidden > 0
      ? [
          placements.hidden === 1
            ? "1 more page"
            : `${placements.hidden} more pages`,
        ]
      : []),
    ...(placements.hiddenLayouts > 0
      ? [
          placements.hiddenLayouts === 1
            ? "1 more header & footer"
            : `${placements.hiddenLayouts} more headers & footers`,
        ]
      : []),
  ];
  return parts.length === 0
    ? null
    : `And ${parts.join(" and ")} you can't open.`;
}

export interface FormPagesLinkProps {
  placements: FormPlacements | undefined;
}

export function FormPagesLink({
  placements,
}: FormPagesLinkProps): JSX.Element | null {
  const describedBy = useId();
  if (placements === undefined || !isPlaced(placements)) return null;
  const label = usedOnLabel(placements);
  const hidden = hiddenNote(placements);
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-describedby={describedBy}
          className="hidden gap-1.5 px-2 md:inline-flex"
        >
          <FileText aria-hidden="true" className="size-4" />
          {/* The full words where they fit; a compact form keeps Save on the
              bar. The button is named by the words it shows, as a label must
              be (WCAG 2.5.3), and described by the full ones, which also head
              the list it opens. */}
          <span className="xl:hidden">{compactUsedOnLabel(placements)}</span>
          <span className="hidden xl:inline">{label}</span>
        </Button>
      </PopoverTrigger>
      <span id={describedBy} className="sr-only">
        {label}
      </span>
      <PopoverContent align="end" className="w-80 p-0">
        <p className="border-b border-border px-3 py-2 text-sm font-medium">
          {label}
        </p>
        <ul className="max-h-72 overflow-y-auto py-1">
          {placements.pages.map(page => (
            <PlacementRow
              key={`${page.collection}/${page.id ?? ""}`}
              href={pageHref(page)}
              title={page.title}
              badges={[page.published ? "Published" : "Draft"]}
            />
          ))}
        </ul>
        {placements.layouts.length === 0 ? null : (
          <>
            <p className="border-t border-border px-3 pt-2 text-xs font-medium text-muted-foreground">
              Header & footer, shown on every page it wraps
            </p>
            <ul className="py-1">
              {placements.layouts.map(set => (
                <PlacementRow
                  key={`${set.collection}/${set.id}`}
                  href={set.editHref}
                  title={set.title}
                  badges={setBadges(set)}
                />
              ))}
            </ul>
          </>
        )}
        {hidden === null ? null : (
          <p className="border-t border-border px-3 py-2 text-xs text-muted-foreground">
            {hidden}
          </p>
        )}
        {placements.complete ? null : (
          <p className="border-t border-border px-3 py-2 text-xs text-muted-foreground">
            {"Still counting the site's older pages, so there may be more."}
          </p>
        )}
      </PopoverContent>
    </Popover>
  );
}
