/**
 * The Schema changes page is a super admin's: the schema journal's read
 * answers no one else (`GET /api/schema/journal` refuses them), so the page
 * says so instead of drawing a list that cannot load. The server's refusal
 * is the gate; this only tells the person on the page.
 *
 * As the route guards do, it decides nothing until the permissions have
 * answered, and a failed answer says the access couldn't be checked rather
 * than refusing a super admin whose permissions did not arrive.
 */
import type { JSX, ReactNode } from "react";

import { PageContainer } from "@admin/components/layout/page-container";
import { SectionErrorFallback } from "@admin/components/shared/error-fallbacks";
import { ScreenOutlineFor } from "@admin/components/shared/loading-frame/screen-outline-for";
import { NoAccessPage } from "@admin/components/shared/no-access-page";
import { useRoutedPathname } from "@admin/context/RoutedPathnameContext";
import { useCurrentUserPermissions } from "@admin/hooks/useCurrentUserPermissions";

export function SchemaChangesGuard({
  children,
}: {
  children: ReactNode;
}): JSX.Element {
  const { isSuperAdmin, isLoading, hasAnswer, error, retry } =
    useCurrentUserPermissions();
  const pathname = useRoutedPathname();

  if (isLoading) return <ScreenOutlineFor pathname={pathname ?? ""} />;
  if (!hasAnswer && error) {
    return (
      <PageContainer className="py-8">
        <SectionErrorFallback
          title="Couldn't check your access"
          description="The admin couldn't load your permissions, so it can't tell whether you can open this page."
          error={error}
          reset={retry}
        />
      </PageContainer>
    );
  }
  if (!isSuperAdmin) return <NoAccessPage />;
  return <>{children}</>;
}
