/**
 * The Schema changes screen under Builders: its trail and heading, then the
 * recent schema changes (`SchemaChangesList`), or what stands in for them
 * while they load, when they could not be read, or when there are none.
 *
 * @module components/features/schema-changes/SchemaChangesScreen
 */

import { PageHeader } from "@nextlyhq/ui";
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
    body = (
      <SchemaChangesList
        rows={rows}
        names={names}
        now={now}
        hasMore={journal.hasNextPage}
        loadingMore={journal.isFetchingNextPage}
        onLoadMore={() => void journal.fetchNextPage()}
      />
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
