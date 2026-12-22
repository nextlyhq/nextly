/**
 * The Content panel's Views: lists across every collection and Single the
 * reader may read, under the search box. Recently edited (each document's
 * latest save, by anyone) and Drafts for everyone; Scheduled for a reader of
 * releases; and Waiting for my review where anything can wait for the
 * reader's review. Drafts, Scheduled and Waiting show how many they list,
 * only above none, as "99+" where the server counted only so far.
 *
 * The rows are drawn at once and never wait for the numbers, and the panel
 * never waits for them either: the numbers fill in as they arrive, and a read
 * that failed draws the rows without them and offers to ask again.
 *
 * @module components/layout/sidebar/ContentViews
 */
import type { JSX, MouseEvent } from "react";

import {
  CalendarClock,
  Clock,
  FilePenLine,
  Inbox,
  type LucideIcon,
} from "@admin/components/icons";
import { Link } from "@admin/components/ui/link";
import { ROUTES } from "@admin/constants/routes";
import { useContentViewCounts } from "@admin/hooks/queries/useContentViews";
import { useWaitingCount } from "@admin/hooks/queries/useWaitingForMe";
import { useCurrentUserPermissions } from "@admin/hooks/useCurrentUserPermissions";
import { cn } from "@admin/lib/utils";
import type { ContentViewCount } from "@admin/services/contentViewsApi";

import { ContentFold } from "./ContentFold";
import type { ContentFolds } from "./lib/content-folds";

import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "./index";

/** The key the Views' fold is remembered under, beside the headings' own. */
export const VIEWS_FOLD_KEY = "views";

/** One View's row, in the panel's order. */
interface ViewRow {
  label: string;
  href: string;
  icon: LucideIcon;
  /** Its number, where the View has one and it is known. */
  count?: ContentViewCount | null;
}

/** A View's number as drawn: none at zero or while unknown, "99+" for a floor. */
function countWords(count: ContentViewCount | null | undefined): string | null {
  if (!count || count.count <= 0) return null;
  return `${count.count}${count.atLeast ? "+" : ""}`;
}

function ViewLink({
  row,
  isActive,
}: {
  row: ViewRow;
  isActive: (href?: string, exact?: boolean) => boolean;
}): JSX.Element {
  const current = isActive(row.href, true);
  const words = countWords(row.count);
  const Icon = row.icon;
  return (
    <SidebarMenuItem>
      <SidebarMenuButton asChild tooltip={row.label} isActive={current}>
        <Link
          href={row.href}
          aria-current={current ? "page" : undefined}
          // Heard as "Drafts, 3": its text alone runs the two together.
          aria-label={words === null ? undefined : `${row.label}, ${words}`}
        >
          <Icon
            aria-hidden="true"
            className={cn(
              "h-4 w-4 shrink-0",
              !current && "text-muted-foreground"
            )}
          />
          <span className="min-w-0 truncate">{row.label}</span>
          {/* A real space between the label and its number, so the text
              reads as the name says it. */}
          {words === null ? null : " "}
          {words === null ? null : (
            <span className="ml-auto text-xs font-medium tabular-nums text-muted-foreground">
              {words}
            </span>
          )}
        </Link>
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
}

export function ContentViews({
  leadsWithReviews,
  isActive,
  folds,
  onClickCapture,
}: {
  /** Whether anything can wait for the reader's review, as the review scope says. */
  leadsWithReviews: boolean;
  isActive: (href?: string, exact?: boolean) => boolean;
  folds: ContentFolds;
  /** Keeps the View a click opens as the person's last list, as the panel's own links do. */
  onClickCapture: (event: MouseEvent<HTMLElement>) => void;
}): JSX.Element {
  const counts = useContentViewCounts();
  const waiting = useWaitingCount({ enabled: leadsWithReviews });
  // Offered by the admin's one releases capability; the server's numbers
  // leave Scheduled out too, for a reader it may not show releases.
  const readsReleases =
    useCurrentUserPermissions().capabilities.canViewReleases &&
    counts.data?.scheduled !== null;

  const rows: ViewRow[] = [
    { label: "Recently edited", href: ROUTES.CONTENT_RECENT, icon: Clock },
    {
      label: "Drafts",
      href: ROUTES.CONTENT_DRAFTS,
      icon: FilePenLine,
      count: counts.data?.drafts,
    },
    ...(readsReleases
      ? [
          {
            label: "Scheduled",
            href: ROUTES.CONTENT_SCHEDULED,
            icon: CalendarClock,
            count: counts.data?.scheduled,
          },
        ]
      : []),
    ...(leadsWithReviews
      ? [
          {
            label: "Waiting for my review",
            href: ROUTES.CONTENT_WAITING,
            icon: Inbox,
            count:
              waiting.count === null
                ? null
                : { count: waiting.count, atLeast: waiting.atLeast },
          },
        ]
      : []),
  ];

  return (
    <nav
      aria-label="Views"
      // Busy while the numbers are on their way; the rows are already there.
      aria-busy={counts.isPending || undefined}
      onClickCapture={onClickCapture}
    >
      <ContentFold
        foldKey={VIEWS_FOLD_KEY}
        label="Views"
        level="heading"
        folds={folds}
      >
        <SidebarMenu>
          {rows.map(row => (
            <ViewLink key={row.href} row={row} isActive={isActive} />
          ))}
        </SidebarMenu>
        {counts.error ? (
          // The rows still open their Views; only the numbers are missing.
          <p className="flex items-center gap-2 px-3 pt-1 text-xs text-muted-foreground">
            <span>Numbers didn&apos;t load.</span>
            <button
              type="button"
              onClick={counts.retry}
              className="rounded-sm font-medium text-foreground underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
            >
              Try again
            </button>
          </p>
        ) : null}
      </ContentFold>
    </nav>
  );
}
