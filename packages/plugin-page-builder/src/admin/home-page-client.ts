/**
 * The admin's side of the site's homepage: which page it is, read once and
 * shared by every surface that shows it (the builder's Pages panel, every
 * row of the Pages list, Site settings, a page's Settings), and setting it.
 *
 * The read is the admin's cached plugin-route read, so a list of many rows
 * draws its badges from one request. A set refreshes it, and the admin's
 * read of which actions the homepage holds (its Delete, its Unpublish
 * question), so the badge and the held actions move together.
 *
 * @module @nextlyhq/plugin-page-builder/admin/home-page-client
 */
import {
  usePluginRoute,
  usePluginRouteMutation,
} from "@nextlyhq/plugin-sdk/admin";
import { useCallback, useEffect, useRef } from "react";

import {
  HOME_PAGE_HOLDS_PATH,
  HOME_PAGE_ROUTE_PATH,
  type HomePageChosen,
  type HomePageRead,
  type SetHomePageRequest,
} from "../home-page/contract";
import { PAGE_BUILDER_PLUGIN_NAME } from "../library-contract";

/** Where the homepage read stands. */
export type HomePageState =
  | { readonly state: "loading" }
  | { readonly state: "failed"; readonly retry: () => void }
  | ({ readonly state: "ready" } & HomePageRead);

/** Whether `body` is the read the contract promises, checked not trusted. */
function isRead(body: unknown): body is HomePageRead {
  const read = body as { mode?: unknown; pages?: unknown } | null | undefined;
  return (
    (read?.mode === "pages" || read?.mode === "code") &&
    typeof read.pages === "string"
  );
}

/**
 * The site's homepage, from the one cached read every surface shares, read
 * again whenever it is set from any of them.
 */
export function useHomePage(): HomePageState {
  const read = usePluginRoute<HomePageRead>({
    plugin: PAGE_BUILDER_PLUGIN_NAME,
    path: HOME_PAGE_ROUTE_PATH,
    // Read again as a surface mounts: which page is home changes without a
    // reload, from another surface or another person.
    staleTime: 0,
  });
  if (read.pending) return { state: "loading" };
  // An answer that is not the read the contract promises is a failure,
  // never "no homepage".
  if (read.error !== null || !isRead(read.data)) {
    return { state: "failed", retry: read.refetch };
  }
  return {
    state: "ready",
    page: read.data.page ?? null,
    mode: read.data.mode,
    pages: read.data.pages,
  };
}

/**
 * Whether `page` is the site's homepage, by the one shared read: false while
 * it is read, where it failed, and for no page.
 */
export function useIsHomePage(
  page: { readonly collection: string; readonly id: string } | null | undefined
): boolean {
  const home = useHomePage();
  return (
    page != null &&
    home.state === "ready" &&
    home.page?.collection === page.collection &&
    home.page.id === page.id
  );
}

/** The homepage's id, once the read is ready, else null. */
export function homePageIdOf(home: HomePageState): string | null {
  return home.state === "ready" ? (home.page?.id ?? null) : null;
}

/** What a set answers: the change it made. */
interface SetAnswer {
  readonly item?: HomePageChosen;
}

/**
 * Set a page as the homepage (or none with null), as a function of the
 * surface's render. Resolves with the change it made, or undefined where the
 * route refused it or could not be reached; `onRefused` is told why, with
 * the admin's parsed error, once the write has failed.
 *
 * Through the plugin write the admin caches for, naming the reads it makes
 * stale: the homepage read and the read of which actions the homepage holds
 * (its Delete, its Unpublish question), so wherever either is drawn it is
 * read again and the badge and the held actions move together.
 */
export function useSetHomePage(
  onRefused: (error: Error) => void
): (id: string | null) => Promise<HomePageChosen | undefined> {
  const { write, error } = usePluginRouteMutation<
    SetHomePageRequest,
    SetAnswer
  >({
    plugin: PAGE_BUILDER_PLUGIN_NAME,
    path: HOME_PAGE_ROUTE_PATH,
    invalidates: [HOME_PAGE_ROUTE_PATH, HOME_PAGE_HOLDS_PATH],
  });
  // The surface's latest callback, so a new one each render does not report
  // the same failure again.
  const refused = useRef(onRefused);
  useEffect(() => {
    refused.current = onRefused;
  }, [onRefused]);
  // Each failure is its own error, so this reports each one once.
  useEffect(() => {
    if (error !== null) refused.current(error);
  }, [error]);
  return useCallback(
    async (id: string | null) => (await write({ page: id }))?.item,
    [write]
  );
}
