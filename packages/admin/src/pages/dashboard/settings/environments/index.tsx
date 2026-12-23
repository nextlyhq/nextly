"use client";

/**
 * Settings › Environments: which copy of the site this is, and what it does
 * differently so it can't reach real people by mistake. Read by whoever may
 * read settings; what each reader may change is decided on the page.
 */

import type React from "react";

import { EnvironmentsSettings } from "@admin/components/features/environments/settings/EnvironmentsSettings";
import { SettingsLayout } from "@admin/components/features/settings/SettingsLayout";
import { PageContainer } from "@admin/components/layout/page-container";
import { PageErrorFallback } from "@admin/components/shared/error-fallbacks";
import { QueryErrorBoundary } from "@admin/components/shared/query-error-boundary";

const ENVIRONMENTS_PAGE = {
  title: "Environments",
  description:
    "Which copy of the site this is, and what it does differently so it can't reach real people by mistake.",
  crumb: "Environments",
} as const;

export default function EnvironmentsPage(): React.JSX.Element {
  return (
    <QueryErrorBoundary fallback={<PageErrorFallback />}>
      <PageContainer type="list">
        <SettingsLayout {...ENVIRONMENTS_PAGE}>
          <EnvironmentsSettings />
        </SettingsLayout>
      </PageContainer>
    </QueryErrorBoundary>
  );
}
