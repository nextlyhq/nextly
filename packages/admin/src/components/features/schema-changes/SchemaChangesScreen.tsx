/**
 * The Schema changes screen under Builders: its trail and heading, then the
 * recent schema changes (`SchemaChangesList`), or what stands in for them
 * while they load, when they could not be read, or when there are none.
 * A read that fails once rows are shown keeps them, and says so beside them:
 * a refresh that failed, above the list, as it may be out of date; a page
 * that did not load, below it, where "Load more" tries again.
 *
 * @module components/features/schema-changes/SchemaChangesScreen
 */

import { Alert, AlertDescription, Button, PageHeader } from "@nextlyhq/ui";
import type { JSX } from "react";

import { PageContainer } from "@admin/components/layout/page-container";
import { Breadcrumbs, type BreadcrumbItem } from "@admin/components/shared";
import { SectionErrorFallback } from "@admin/components/shared/error-fallbacks";
import { ROUTES } from "@admin/constants/routes";
import { useJournal } from "@admin/hooks/queries/useJournal";
import { useNowTick } from "@admin/hooks/useNowTick";

import { SchemaChangesList } from "./SchemaChangesList";
import { useEntityNames } from "./use-entity-names";

/** Builders › Schema changes; Builders leads where the rail's Builders entry does. */
const TRAIL: BreadcrumbItem[] = [
  { label: "Dashboard", href: ROUTES.DASHBOARD, isDashboard: true },
  { label: "Builders", href: ROUTES.BUILDER_COLLECTIONS },
  { label: "Schema changes" },
];

export function SchemaChangesScreen(): JSX.Element {
  const journal = useJournal();
  const names = useEntityNames();
  // "2m ago" moves on while the page stays open.
  const now = useNowTick();
  const rows = journal.data?.pages.flatMap(page => page.rows) ?? [];

  let body: JSX.Element;
  if (journal.isPending) {
    body = (
      <p role="status" className="text-sm text-muted-foreground">
        Loading the schema changes…
      </p>
    );
  } else if (journal.isError && rows.length === 0) {
    body = (
      <SectionErrorFallback
        title="Couldn't load the schema changes"
        description="The list of recent schema changes didn't load."
        error={journal.error}
        reset={() => void journal.refetch()}
      />
    );
  } else if (rows.length === 0) {
    body = (
      <p className="text-sm text-muted-foreground">
        No schema changes yet. Changes made in the Schema Builder, from code and
        by db:sync show here.
      </p>
    );
  } else {
    // Which read failed is read from the fetch now started, so while one runs, or waits paused
    // for the network, the flags name it, not the one that failed: neither notice shows then,
    // and the one for that fetch shows if it fails too.
    const settled = journal.fetchStatus === "idle";
    body = (
      <div className="space-y-4">
        {/* The rows stay, as the last read left them, but not as if current. */}
        {settled && journal.isRefetchError && (
          <Alert variant="destructive">
            <AlertDescription className="flex items-center justify-between gap-3">
              <span>
                Couldn&apos;t refresh the schema changes, so this list may be
                out of date.
              </span>
              <Button
                type="button"
                size="md"
                variant="outline"
                className="shrink-0"
                onClick={() => void journal.refetch()}
              >
                Try again
              </Button>
            </AlertDescription>
          </Alert>
        )}
        <SchemaChangesList
          rows={rows}
          names={names}
          now={now}
          hasMore={journal.hasNextPage}
          loadingMore={journal.isFetchingNextPage}
          onLoadMore={() => void journal.fetchNextPage()}
        />
        {/* "Load more" stays, and is the way to try the page again. */}
        {settled && journal.isFetchNextPageError && (
          <Alert variant="destructive">
            <AlertDescription>
              Couldn&apos;t load more schema changes. Use Load more to try
              again.
            </AlertDescription>
          </Alert>
        )}
      </div>
    );
  }

  return (
    <PageContainer>
      <div className="space-y-6">
        {/* Drawn into the admin's top bar where there is one, leaving this
            box empty. */}
        <div className="empty:hidden">
          <Breadcrumbs items={TRAIL} />
        </div>
        <PageHeader
          title="Schema changes"
          description="Recent changes to your collections, Singles and field groups, newest first: what changed, who made it, and whether it worked."
        />
        {body}
      </div>
    </PageContainer>
  );
}
