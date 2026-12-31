"use client";

/**
 * Settings › Activity log: every change on the site, and who or what made
 * it, for a holder of "View activity log". The route refuses anyone else, as
 * it refuses any missing permission.
 */

import type React from "react";

import { ActivityLogScreen } from "@admin/components/features/activity-log/ActivityLogScreen";
import { PageContainer } from "@admin/components/layout/page-container";
import { PageErrorFallback } from "@admin/components/shared/error-fallbacks";
import { QueryErrorBoundary } from "@admin/components/shared/query-error-boundary";

export default function ActivityLogPage(): React.JSX.Element {
  return (
    <QueryErrorBoundary fallback={<PageErrorFallback />}>
      <PageContainer type="list">
        <ActivityLogScreen />
      </PageContainer>
    </QueryErrorBoundary>
  );
}
