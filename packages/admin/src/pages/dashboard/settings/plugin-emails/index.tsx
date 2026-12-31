"use client";

/**
 * Settings › Plugin emails: the emails plugins may send the site's owners,
 * each turned off or on by an owner for every owner. Owners only: the route
 * is `superAdminOnly`, and the server's routes refuse anyone else too.
 */

import type React from "react";

import {
  PLUGIN_EMAILS_WORDS,
  PluginEmailsSettings,
} from "@admin/components/features/settings/plugin-emails/PluginEmailsSettings";
import { SettingsLayout } from "@admin/components/features/settings/SettingsLayout";
import { PageContainer } from "@admin/components/layout/page-container";
import { PageErrorFallback } from "@admin/components/shared/error-fallbacks";
import { QueryErrorBoundary } from "@admin/components/shared/query-error-boundary";

export default function PluginEmailsPage(): React.JSX.Element {
  return (
    <QueryErrorBoundary fallback={<PageErrorFallback />}>
      <PageContainer type="list">
        <SettingsLayout
          title="Plugin emails"
          description={PLUGIN_EMAILS_WORDS.intro}
          crumb="Plugin emails"
        >
          <PluginEmailsSettings />
        </SettingsLayout>
      </PageContainer>
    </QueryErrorBoundary>
  );
}
