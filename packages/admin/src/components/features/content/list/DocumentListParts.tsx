/**
 * The parts the content lists across collections and Singles share: the
 * Waiting for my review page and the Content panel's View pages. Each row
 * opens with its document (a link to it) and where it lives, and a list longer
 * than a page is walked with Previous and Next. One implementation, so the
 * pages read and behave alike.
 *
 * @module components/features/content/list/DocumentListParts
 */
import { Button } from "@nextlyhq/ui";
import type { JSX } from "react";

import { Link } from "@admin/components/ui/link";

/**
 * A row's first two cells: its document's title, linked to where it opens,
 * and the collection or Single it lives in.
 */
export function DocumentCells({
  title,
  href,
  where,
}: {
  title: string;
  href: string;
  where: string;
}): JSX.Element {
  return (
    <>
      <td className="px-3 py-2">
        <Link
          href={href}
          className="font-medium text-foreground underline-offset-4 hover:underline"
        >
          {title}
        </Link>
      </td>
      <td className="px-3 py-2 text-muted-foreground">{where}</td>
    </>
  );
}

/**
 * Previous and Next under a list, around the page number, drawn only where
 * the list has another page. `onPage` is handed the page to show.
 */
export function ListPager({
  label,
  page,
  hasPrev,
  hasNext,
  onPage,
}: {
  /** The pager's accessible name, such as "Drafts pages". */
  label: string;
  page: number;
  hasPrev: boolean;
  hasNext: boolean;
  onPage: (page: number) => void;
}): JSX.Element | null {
  if (!hasPrev && !hasNext) return null;
  return (
    <nav aria-label={label} className="flex items-center justify-between">
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={!hasPrev}
        onClick={() => onPage(Math.max(1, page - 1))}
      >
        Previous
      </Button>
      <span className="text-sm text-muted-foreground">Page {page}</span>
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={!hasNext}
        onClick={() => onPage(page + 1)}
      >
        Next
      </Button>
    </nav>
  );
}
