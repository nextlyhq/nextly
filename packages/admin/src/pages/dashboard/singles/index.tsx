/**
 * Singles List Page
 *
 * Displays all Singles (code-first, UI-created, and built-in) in a unified view.
 * Provides Single management capabilities including:
 * - Creating new Singles via the Visual Single Builder
 * - Viewing Single metadata (source, migration status, field count)
 * - Editing schema (UI Singles only), editing documents, and deleting Singles
 * - Filtering by source and migration status
 * - Searching by label/slug
 *
 * Singles are single-document entities
 * for storing site-wide configuration such as site settings, navigation menus,
 * footers, and homepage configurations.
 *
 * @module pages/dashboard/singles
 */

import { Button, PageHeader } from "@nextlyhq/ui";
import type React from "react";

import { Plus } from "@admin/components/icons";
import { PageContainer } from "@admin/components/layout/page-container";
import { Breadcrumbs } from "@admin/components/shared";
import { PageErrorFallback } from "@admin/components/shared/error-fallbacks";
import { QueryErrorBoundary } from "@admin/components/shared/query-error-boundary";
import { Link } from "@admin/components/ui/link";
import { ROUTES } from "@admin/constants/routes";
import { useContentTrail } from "@admin/lib/navigation/content-trail";

import SinglesTable from "./components/SinglesTable";

/**
 * Singles List Page Component
 *
 * Main page for viewing and managing Singles.
 */
const SinglesPage: React.FC = () => {
  // Where the list of Singles sits, by the one trail model: under Content.
  const trail = useContentTrail({ kind: "view", name: "Singles" });
  return (
    <QueryErrorBoundary fallback={<PageErrorFallback />}>
      <PageContainer>
        {/* Breadcrumbs */}
        <Breadcrumbs
          items={[
            ...trail.steps.map(step => ({ ...step })),
            { label: trail.current },
          ]}
          className="mb-6"
        />

        {/* Page header */}
        <PageHeader
          title="Singles"
          description="Manage single documents"
          actions={
            <>
              <div className="flex items-center gap-2">
                <Link
                  href={ROUTES.BUILDER_SINGLES_NEW}
                  className="w-full sm:w-auto"
                >
                  <Button size="md">
                    <Plus className="h-4 w-4" />
                    <span>New Single</span>
                  </Button>
                </Link>
              </div>
            </>
          }
        />

        {/* Singles table */}
        <SinglesTable />
      </PageContainer>
    </QueryErrorBoundary>
  );
};

export default SinglesPage;
