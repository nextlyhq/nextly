/**
 * The admin's side of the site's homepage: which page it is, read once and
 * shared by every surface that shows it (the builder's Pages panel, the
 * admin's Pages list, Site settings, a page's Settings), and setting it.
 *
 * A set tells every surface reading the homepage to read it again, so the
 * Pages panel's house and the list's badge move together.
 *
 * @module @nextlyhq/plugin-page-builder/admin/home-page-client
 */
import { readPluginRoute, writePluginRoute } from "@nextlyhq/plugin-sdk/admin";
import { useCallback, useEffect, useState } from "react";

import {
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

/** Every surface reading the homepage, told when it changes. */
const readers = new Set<() => void>();

/** Tell every surface reading the homepage to read it again. */
function homePageChanged(): void {
  for (const reread of readers) reread();
}

/**
 * The site's homepage, read when the surface mounts and again whenever it is
 * set from any surface.
 */
export function useHomePage(): HomePageState {
  const [answer, setAnswer] = useState<HomePageState>({ state: "loading" });
  const [generation, setGeneration] = useState(0);
  const reread = useCallback(() => setGeneration(count => count + 1), []);
  useEffect(() => {
    readers.add(reread);
    return () => {
      readers.delete(reread);
    };
  }, [reread]);
  useEffect(() => {
    const controller = new AbortController();
    readPluginRoute<HomePageRead>({
      plugin: PAGE_BUILDER_PLUGIN_NAME,
      path: HOME_PAGE_ROUTE_PATH,
      signal: controller.signal,
    })
      .then(body => {
        if (controller.signal.aborted) return;
        // An answer that is not the read the contract promises is a failure,
        // never "no homepage".
        if (
          body === undefined ||
          (body.mode !== "pages" && body.mode !== "code")
        ) {
          setAnswer({ state: "failed", retry: reread });
          return;
        }
        setAnswer({ state: "ready", page: body.page ?? null, mode: body.mode });
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setAnswer({ state: "failed", retry: reread });
        }
      });
    return () => controller.abort();
  }, [generation, reread]);
  return answer;
}

/** The homepage's id, once the read is ready, else null. */
export function homePageIdOf(home: HomePageState): string | null {
  return home.state === "ready" ? (home.page?.id ?? null) : null;
}

/**
 * Set the page `id` as the homepage (or none with null). Rejects with the
 * admin's parsed error when the route refuses, as every plugin write does;
 * every surface reading the homepage reads it again once it is set.
 */
export async function setHomePage(id: string | null): Promise<HomePageChosen> {
  const body: SetHomePageRequest = { page: id };
  const answer = await writePluginRoute<{ item?: HomePageChosen }>({
    plugin: PAGE_BUILDER_PLUGIN_NAME,
    path: HOME_PAGE_ROUTE_PATH,
    method: "POST",
    body,
  });
  homePageChanged();
  if (answer?.item === undefined) {
    throw new Error("The homepage route answered without the change it made.");
  }
  return answer.item;
}
