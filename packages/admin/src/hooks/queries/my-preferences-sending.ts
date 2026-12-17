/**
 * Sending the person's preference changes, and reading which list a Content
 * panel link opens: loaded with the first change rather than with the admin's
 * shell, since neither runs before the person clicks. The change itself is
 * drawn by `useMyPreferences` before this is loaded.
 *
 * @module hooks/queries/my-preferences-sending
 */
import type { QueryClient } from "@tanstack/react-query";

import { ROUTES } from "@admin/constants/routes";
import { protectedApi } from "@admin/lib/api/protectedApi";
import { singleOnPath } from "@admin/lib/content-address";

import {
  applyPreferencesChange,
  hasDrawnAnAnswer,
  keepAnswer,
  latestChange,
  MY_PREFERENCES_KEY,
  MY_PREFERENCES_PATH,
  type MyPreferences,
  type MyPreferencesChange,
  noteAnswerDrawn,
  notePreferencesUnread,
  stillTheirs,
} from "./useMyPreferences";

/**
 * Each page's change on its way, settled either way, by its query cache and
 * the person who made it: a change is sent once the one before it has been
 * answered, so the server keeps them in the order the person made them,
 * whatever order requests would otherwise arrive in, across a sign-out and
 * back in too. None while nothing is on its way, so a change is sent at once.
 *
 * 🔴 Kept per person: the person who signs in next never waits behind the
 * last person's request, which may never be answered; its answer is theirs and
 * not drawn (`stillTheirs`), and a change of theirs still waiting is not sent.
 * A change made before anyone is confirmed is queued by its session.
 */
const writing = new WeakMap<QueryClient, Map<string, Promise<void>>>();

/** Send `write` after the change on its way from `writer` on this page, or at once. */
function inOrder<T>(
  queryClient: QueryClient,
  writer: string,
  write: () => Promise<T>
): Promise<T> {
  const byWriter = writing.get(queryClient) ?? new Map<string, Promise<void>>();
  writing.set(queryClient, byWriter);
  // Another person's change still on its way is left to settle on its own:
  // nothing waits on it here any more, so its entry is let go rather than
  // kept for the page's life where it never settles.
  for (const other of [...byWriter.keys()]) {
    if (other !== writer) byWriter.delete(other);
  }
  const before = byWriter.get(writer);
  const sending = before === undefined ? write() : before.then(write);
  const settled = sending.then(
    () => undefined,
    () => undefined
  );
  byWriter.set(writer, settled);
  void settled.then(() => {
    if (byWriter.get(writer) === settled) byWriter.delete(writer);
  });
  return sending;
}

/**
 * Send `change`, already drawn as change number `mine` in device-memory
 * session `session`, and draw the answer if it answers the latest. Settles
 * once the change is answered, or refused and the read after it is done.
 */
export function sendDrawnChange(
  queryClient: QueryClient,
  change: MyPreferencesChange,
  mine: number,
  session: number,
  /** The person confirmed when the change was made, or `null` before one is. */
  person: string | null
): Promise<void> {
  return inOrder(queryClient, person ?? `session:${session}`, () =>
    // Waiting its turn, the change may outlive the person who made it: sent
    // after they signed out, it would change whoever signed in next.
    stillTheirs(session)
      ? protectedApi.patch<{ item: MyPreferences }>(MY_PREFERENCES_PATH, change)
      : Promise.reject(new Error("The person who made this change left."))
  )
    .then(answer => {
      if (mine !== latestChange() || !stillTheirs(session)) return;
      keepAnswer(answer.item);
      queryClient.setQueryData(MY_PREFERENCES_KEY, answer.item);
      noteAnswerDrawn(queryClient, session);
    })
    .catch(() => {
      // Refused or not sent: the change stays drawn, and is not kept. Nothing
      // to say to the person, who sees what they chose, and nothing to retry.
      // Where no answer of the server's is drawn yet (the read was let go for
      // a change, whose own answer never came or was not the latest), the
      // preferences are read once more and the change drawn on them, so the
      // rest are the server's, not defaults or the device's copy.
      if (hasDrawnAnAnswer(queryClient) || mine !== latestChange()) return;
      if (!stillTheirs(session)) return;
      return protectedApi
        .get<MyPreferences>(MY_PREFERENCES_PATH)
        .then(fresh => {
          if (mine !== latestChange() || !stillTheirs(session)) return;
          keepAnswer(fresh);
          queryClient.setQueryData(
            MY_PREFERENCES_KEY,
            applyPreferencesChange(fresh, change)
          );
          noteAnswerDrawn(queryClient, session);
        })
        .catch(() => {
          // Not read either: the drawn change stands for the page, and the
          // query says the preferences could not be read, so a screen
          // waiting for the person's own answer stops waiting.
          notePreferencesUnread(queryClient, mine, session);
        });
    });
}

/** A route's path as a pattern matching its `[param]` segments. */
function routePattern(route: string): RegExp {
  const escaped = route
    .split("/")
    .map(segment =>
      /^\[[a-z]+\]$/.test(segment)
        ? "([A-Za-z0-9_-]+)"
        : segment.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    )
    .join("/");
  return new RegExp(`^${escaped}/?$`);
}

const COLLECTION_LIST = routePattern(ROUTES.COLLECTION_ENTRIES);
const VIEW = routePattern(`${ROUTES.CONTENT}/[view]`);

/**
 * The last list a Content panel link opens, as it is kept: a collection's
 * list, a Single (in its form or one of its own views) or one of the panel's
 * Views; `null` for any other link.
 */
export function lastListOfHref(href: string): string | null {
  let path: string;
  try {
    path = new URL(href, "http://admin.invalid").pathname;
  } catch {
    return null;
  }
  const collection = COLLECTION_LIST.exec(path);
  if (collection) return `collection:${collection[1]}`;
  // A Single in its form or one of its own views (the Page Builder for a
  // Homepage), as the panel's link opens one: still that Single, kept as it.
  const single = singleOnPath(path);
  if (single !== null) return `single:${single}`;
  const view = VIEW.exec(path);
  if (view) return `view:${view[1]}`;
  return null;
}
