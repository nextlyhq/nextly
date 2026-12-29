/**
 * The parts the content lists across collections and Singles share: the
 * Waiting for my review page and the Content panel's View pages. Each row
 * opens with its document (a link to it) and where it lives, a list still
 * being read shows placeholder rows, and a list longer than a page is walked
 * with Previous and Next. One implementation, so the pages read and behave
 * alike, drawn with the shared table so they look like the collection lists.
 *
 * @module components/features/content/list/DocumentListParts
 */
import {
  Button,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TableSkeleton,
} from "@nextlyhq/ui";
import type { JSX, ReactNode } from "react";

import { Link } from "@admin/components/ui/link";

/**
 * A list's table: the bordered frame every admin list draws its table in, a
 * caption naming it for assistive technology, a header row of `headings`, and
 * the rows as `children`.
 */
export function DocumentTable({
  caption,
  headings,
  children,
}: {
  caption: string;
  headings: readonly string[];
  children: ReactNode;
}): JSX.Element {
  return (
    <div className="table-wrapper overflow-hidden rounded-md border border-border bg-card">
      <Table>
        <caption className="sr-only">{caption}</caption>
        <TableHeader>
          <TableRow>
            {headings.map(heading => (
              <TableHead key={heading} scope="col">
                {heading}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>{children}</TableBody>
      </Table>
    </div>
  );
}

/**
 * Placeholder rows while a list is read, as many columns as its table, so a
 * list still loading never looks like an empty one. Announced by `label` to
 * assistive technology, which the grey bars alone would not say.
 */
export function DocumentListLoading({
  label,
  columns,
}: {
  label: string;
  columns: number;
}): JSX.Element {
  return (
    <div role="status" aria-label={label}>
      <TableSkeleton columns={columns} rowCount={8} hideFooter />
    </div>
  );
}

/**
 * A row's first two cells: its document's title, linked to where it opens,
 * and the collection or Single it lives in. Drawn with the shared table's
 * cell, so these lists keep the spacing of the collection lists beside them.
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
      <TableCell>
        <Link
          href={href}
          className="font-medium text-foreground underline-offset-4 hover:underline"
        >
          {title}
        </Link>
      </TableCell>
      <TableCell className="text-muted-foreground">{where}</TableCell>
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
