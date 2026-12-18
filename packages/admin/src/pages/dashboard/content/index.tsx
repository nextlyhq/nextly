"use client";

/**
 * Where `/admin/content`, `/admin/collections` and `/admin/singles` lead: to
 * the same place a click on Content opens (`useContentLanding`), in place of
 * the address asked at, so Back skips it. A reader who may open no collection
 * and no Single, or a site with none, stays here and is told so, offered to
 * build one where they may.
 *
 * Where all they may open here opens in another menu, the page asks them to
 * choose from Content's own menu instead of switching menus for them.
 *
 * A Single's way back ("Back to content") leads here naming the Single left
 * (`?leaving=<slug>`), which is then never where the person lands.
 *
 * @module pages/dashboard/content/index
 */
import { Button, PageHeader } from "@nextlyhq/ui";
import { useEffect, type JSX } from "react";

import { List, Plus } from "@admin/components/icons";
import { PageContainer } from "@admin/components/layout/page-container";
import { SectionErrorFallback } from "@admin/components/shared/error-fallbacks";
import { Link } from "@admin/components/ui/link";
import { ROUTES } from "@admin/constants/routes";
import { useBranding } from "@admin/context/providers/BrandingProvider";
import { useContentLanding } from "@admin/hooks/useContentLanding";
import { useCurrentUserPermissions } from "@admin/hooks/useCurrentUserPermissions";
import {
  useLocationPathname,
  useSearchParams,
} from "@admin/hooks/useSearchParams";
import { replaceTo } from "@admin/lib/navigation";
import { CHANGE_SETTINGS } from "@admin/lib/permissions/system-policy";
import { singleLeftFrom } from "@admin/lib/sidebar-landing";

/**
 * Whether the reader may build a collection, so the page offers it: the
 * Schema Builder shows on this site, and the reader holds what a schema change
 * asks, create, update and delete on settings, all of them.
 *
 * Only on the site's explicit `true`, as `BuilderGuard` opens the builder:
 * `undefined` (not answered yet, or the read failed) never says it is on, and
 * the link would lead to a page that sends the reader back.
 *
 * The permission list is a read of its own, apart from the content answer the
 * landing waits on: until it answers, `"unknown"`, so an administrator is
 * never told to ask one; `"unread"` where it failed.
 */
function useMayBuildCollections(): boolean | "unknown" | "unread" {
  const { hasPermission, hasAnswer, error } = useCurrentUserPermissions();
  const branding = useBranding();
  if (!hasAnswer) return error === null ? "unknown" : "unread";
  return branding.showBuilder === true && CHANGE_SETTINGS.every(hasPermission);
}

/**
 * What the page shows while it decides where to go or what to offer: nothing
 * seen, and one status a screen reader announces, so a slow answer is not
 * silence. The landing and the empty state share it.
 */
function Deciding(): JSX.Element {
  return (
    <div className="h-32">
      {/* The page's one heading, read but not seen, as every state has one. */}
      <div className="sr-only">
        <PageHeader title="Content" />
      </div>
      <p role="status" className="sr-only">
        Loading content
      </p>
    </div>
  );
}

/** Everything Content lists for the reader opens in another menu: they choose. */
function ChooseContent(): JSX.Element {
  return (
    <PageContainer type="list">
      <PageHeader
        title="Content"
        description="Choose a collection or Single from the Content menu to open it."
      />
    </PageContainer>
  );
}

/** There is nothing here the reader can open, and, to one who may build one, how to start. */
function NothingToOpen(): JSX.Element {
  const canBuild = useMayBuildCollections();
  // Nothing is claimed until who may build one is known.
  if (canBuild === "unknown") {
    return <Deciding />;
  }
  // The page's title, from the shared page header like every admin page's:
  // what is missing, why, and the one way forward where the reader has it.
  return (
    // In the admin's page frame, so the title, message and action sit inside
    // the page's own padding as every list page's do.
    <PageContainer type="list">
      <PageHeader
        media={
          <div className="flex h-14 w-14 items-center justify-center rounded-full bg-muted">
            <List
              aria-hidden="true"
              className="h-6 w-6 text-muted-foreground"
            />
          </div>
        }
        title="No content you can open"
        description={
          canBuild === true
            ? "There are no collections or Singles yet. Create a collection to start writing content."
            : canBuild === "unread"
              ? "There are no collections or Singles you can open."
              : "There are no collections or Singles you can open. Ask an administrator for access."
        }
        actions={
          canBuild === true ? (
            <Button asChild>
              <Link href={ROUTES.BUILDER_COLLECTIONS_NEW}>
                <Plus aria-hidden="true" className="mr-2 h-4 w-4" />
                Create a collection
              </Link>
            </Button>
          ) : undefined
        }
      />
    </PageContainer>
  );
}

/** What the page shows of a landing: where there is nothing to open, or to choose from. */
function Landed({ kind }: { kind: "open" | "choose" | "nothing-to-open" }) {
  if (kind === "nothing-to-open") return <NothingToOpen />;
  if (kind === "choose") return <ChooseContent />;
  // On the way: nothing is claimed of the lists.
  return <Deciding />;
}

/** The addresses this page answers, each leading where Content opens. */
const CONTENT_ADDRESSES: ReadonlySet<string> = new Set([
  ROUTES.CONTENT,
  ROUTES.COLLECTIONS,
  ROUTES.SINGLES,
]);

export default function ContentLandingPage(): JSX.Element {
  const state = useContentLanding({
    leaving: singleLeftFrom(useSearchParams().leaving),
  });
  // 🔴 Forwards only while the address is still one of its own. Its forward
  // moves the address while the page is still mounted; read again there, the
  // query it was opened with (`leaving`) is gone, and the landing, decided
  // afresh, would forward a second time, back into the Single being left. A
  // later visit to one of its addresses decides again.
  const atOwnAddress = CONTENT_ADDRESSES.has(
    useLocationPathname().replace(/\/$/, "")
  );
  const forwardTo =
    atOwnAddress && state.status === "settled" && state.landing.kind === "open"
      ? state.landing.href
      : null;
  useEffect(() => {
    // In place of the address it was asked at, so Back skips the bounce.
    if (forwardTo !== null) replaceTo(forwardTo);
  }, [forwardTo]);

  if (state.status === "failed") {
    return (
      <SectionErrorFallback
        title={state.failure.title}
        description={state.failure.description}
        error={state.failure.error ?? undefined}
        reset={state.failure.retry}
      />
    );
  }
  return state.status === "settled" ? (
    <Landed kind={state.landing.kind} />
  ) : (
    <Deciding />
  );
}
