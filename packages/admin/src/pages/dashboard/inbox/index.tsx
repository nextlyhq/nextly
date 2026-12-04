"use client";

/**
 * The Inbox page: every item the person has, in three views ("For you",
 * "Alerts", "Done"), paged and filtered, with marking read, unread and Done.
 *
 * Every admin user has one, at its own address, so it opens by that address
 * even where a plugin hides the Inbox button. It is drawn as the admin's list
 * pages are: its title in the bar's breadcrumb and the page header, the list
 * beneath.
 *
 * @module pages/dashboard/inbox
 */

import { PageHeader } from "@nextlyhq/ui";
import type { JSX } from "react";

import { InboxPage as InboxList } from "@admin/components/features/notifications/InboxPage";
import { PageContainer } from "@admin/components/layout/page-container";
import { Breadcrumbs } from "@admin/components/shared/breadcrumbs";
import { PageErrorFallback } from "@admin/components/shared/error-fallbacks";
import { QueryErrorBoundary } from "@admin/components/shared/query-error-boundary";
import { ROUTES } from "@admin/constants/routes";

export default function InboxPage(): JSX.Element {
  return (
    <QueryErrorBoundary fallback={<PageErrorFallback />}>
      <PageContainer>
        {/* Where the page is, in the top bar, as on every other page. */}
        <Breadcrumbs
          items={[
            { label: "Dashboard", href: ROUTES.DASHBOARD, isDashboard: true },
            { label: "Inbox" },
          ]}
        />
        <PageHeader
          title="Inbox"
          description="What people did that involves you, and what on the site needs fixing."
        />
        <InboxList />
      </PageContainer>
    </QueryErrorBoundary>
  );
}
