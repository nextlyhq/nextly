"use client";

import type React from "react";
import { useEffect } from "react";

import { PageErrorFallback } from "@admin/components/shared/error-fallbacks/PageErrorFallback";
import { NoAccessPage } from "@admin/components/shared/no-access-page";
import { ROUTES } from "@admin/constants/routes";
import {
  useBranding,
  useBrandingStatus,
} from "@admin/context/providers/BrandingProvider";
import { navigateTo } from "@admin/lib/navigation";
import type { PageProps } from "@admin/lib/routing";

interface BuilderGuardProps {
  children: React.ReactNode;
}

/**
 * Route-level guard for the schema builder.
 *
 * The builder is off in production, and wherever `admin.branding.showBuilder`
 * is false; the sidebar already drops its links there — but a bookmark or a pasted URL
 * would still land on the page. This sends those visits back to the dashboard
 * so the builder isn't reachable by address alone.
 *
 * The server refuses the schema writes regardless; this is about not showing a
 * page whose every action would fail.
 *
 * The page is shown only on the server's explicit `true`. `showBuilder` is
 * `undefined` in three cases that look alike here: the answer is in flight,
 * the session has not settled so the request has not started, and the request
 * failed. None of them says the builder is on, so none of them shows it.
 */
export function BuilderGuard({
  children,
}: BuilderGuardProps): React.JSX.Element | null {
  const { showBuilder } = useBranding();
  const { isPending } = useBrandingStatus();
  const isDisabled = showBuilder === false;

  useEffect(() => {
    if (isDisabled) {
      navigateTo(ROUTES.DASHBOARD);
    }
  }, [isDisabled]);

  if (isDisabled) return null;

  if (showBuilder === true) return <>{children}</>;

  // The empty themed container `PrivateRoute` and `PublicRoute` hold a visit
  // on. It is sized to the content area, since the dashboard's frame is
  // already on screen around it.
  if (isPending) {
    return (
      <div
        data-slot="builder-guard-pending"
        aria-busy="true"
        className="min-h-[60vh] bg-background"
      />
    );
  }

  // Settled with no answer. Redirecting would read a failed request as "the
  // builder is off", which nothing said either.
  return (
    <PageErrorFallback
      title="The schema builder could not be loaded"
      description="The admin could not find out whether the schema builder is available on this server. Reload the page to try again."
    />
  );
}

/**
 * The schema builder screens' own gate, inside `BuilderGuard`: the builder is
 * on, and the page opens only for a reader the server lets change the schema
 * (`mayChangeSchema`, judged by the check the definition routes make). Anyone
 * else is told they can't open it, and no builder screen is drawn: every save
 * on it would be refused.
 *
 * Only an explicit `true` opens the page. While the reader's answer is still
 * to come the visit waits, as `BuilderGuard` waits for the builder switch.
 */
export function SchemaChangeGuard({
  children,
}: BuilderGuardProps): React.JSX.Element {
  const { mayChangeSchema } = useBranding();
  const { isPending } = useBrandingStatus();

  if (mayChangeSchema === true) return <>{children}</>;

  if (isPending) {
    return (
      <div
        data-slot="builder-guard-pending"
        aria-busy="true"
        className="min-h-[60vh] bg-background"
      />
    );
  }

  return <NoAccessPage />;
}

/**
 * A schema builder page, opened only behind {@link SchemaChangeGuard}. The
 * route table wraps the builder's screens with it; the user-field screens
 * share the builder's switch but ask permissions of their own, so they are
 * not wrapped.
 */
export function asksSchemaChange(
  Page: React.ComponentType<PageProps>
): React.ComponentType<PageProps> {
  function SchemaBuilderPage(props: PageProps): React.JSX.Element {
    return (
      <SchemaChangeGuard>
        <Page {...props} />
      </SchemaChangeGuard>
    );
  }
  SchemaBuilderPage.displayName = `asksSchemaChange(${Page.displayName ?? Page.name})`;
  // A lazily fetched page keeps its `preload`, which the router calls when a
  // link to the page is pointed at (`startRouteCode`).
  if ("preload" in Page && typeof Page.preload === "function") {
    return Object.assign(SchemaBuilderPage, { preload: Page.preload });
  }
  return SchemaBuilderPage;
}
