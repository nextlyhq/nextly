"use client";

/**
 * The Schema changes page, under Builders: the recent schema changes in
 * plain words, for super admins only (`SchemaChangesGuard`). The route asks
 * for the Schema Builder too, so the page is reachable only where it runs.
 */
import type { JSX } from "react";

import { SchemaChangesScreen } from "@admin/components/features/schema-changes/SchemaChangesScreen";
import { PageErrorFallback } from "@admin/components/shared/error-fallbacks";
import { QueryErrorBoundary } from "@admin/components/shared/query-error-boundary";

import { SchemaChangesGuard } from "./schema-changes-guard";

export default function SchemaChangesPage(): JSX.Element {
  return (
    <SchemaChangesGuard>
      <QueryErrorBoundary fallback={<PageErrorFallback />}>
        <SchemaChangesScreen />
      </QueryErrorBoundary>
    </SchemaChangesGuard>
  );
}
