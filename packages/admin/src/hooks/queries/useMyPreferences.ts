/**
 * What the admin remembers for the signed-in person wherever they sign in:
 * the Content panel's folds, the list they last opened from it, and whether
 * editors show the panel. Read from and written to the server
 * (`/me/preferences`), so a second device draws the admin as they left it.
 *
 * The read is one of the startup request's paths, so a fresh tab has it with
 * the person and the menu, before the panel draws. A change is drawn at once
 * and sent behind it, once the change before it has been answered, so the
 * server keeps changes in the order they were made. A read still on its way
 * is let go, so it cannot land after the change and draw it away; an answer
 * that arrives after the person signed out is dropped; the server's answer
 * replaces the drawn state only when it answers the latest change; and a
 * refused or failed change is left as drawn, without a message or a retry,
 * until another change is kept or the page is left.
 *
 * The frame the admin draws before the server answers (the menu and the
 * outline of a screen) draws from the last answer the server gave on this
 * device, kept with the admin's other interface preferences: written only
 * from the server's answer to the latest change or read, forgotten on
 * signing out, held for the page alone where the site turns remembering off.
 * The frame never reads the person's preferences itself: a read it sent
 * before the session is known could send a signed-out person elsewhere.
 */
import {
  type QueryClient,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useCallback } from "react";

import { ROUTES } from "@admin/constants/routes";
import { protectedApi } from "@admin/lib/api/protectedApi";
import {
  deviceMemorySession,
  keepHeldPreference,
  recallHeldPreference,
} from "@admin/lib/device-memory/device-memory";

/** The path the preferences are read at, and named in the startup request. */
export const MY_PREFERENCES_PATH = "/me/preferences";

const MY_PREFERENCES_KEY = ["me", "preferences"] as const;

/** Where the device keeps the server's last answer, for the frame. */
const ANSWERED_ON_DEVICE_KEY = "nextly:admin:preferences-answered";

/** The signed-in person's preferences, each at its default where unset. */
export interface MyPreferences {
  /** The Content panel's fold keys whose state differs from their default. */
  contentFolds: string[];
  /** The list last opened from the Content panel (`collection:<slug>`, …). */
  contentLastList: string | null;
  /** Whether entry and Single editors show the Content panel. */
  editorPanel: "open" | "folded";
}

/** A change to some of them; each fold names whether it now differs. */
export interface MyPreferencesChange {
  contentFolds?: Record<string, boolean>;
  contentLastList?: string;
  editorPanel?: "open" | "folded";
}

/** The preferences after `change`, as the server applies it. */
export function applyPreferencesChange(
  current: MyPreferences,
  change: MyPreferencesChange
): MyPreferences {
  const next = { ...current };
  if (change.contentFolds !== undefined) {
    const folds = change.contentFolds;
    // Only the change's own keys: `in` also finds the names every object
    // inherits ("constructor", "toString"), which would drop such a fold.
    const kept = current.contentFolds.filter(
      each => !Object.hasOwn(folds, each)
    );
    for (const [each, differs] of Object.entries(folds)) {
      if (differs) kept.push(each);
    }
    next.contentFolds = kept;
  }
  if (change.contentLastList !== undefined) {
    next.contentLastList = change.contentLastList;
  }
  if (change.editorPanel !== undefined) next.editorPanel = change.editorPanel;
  return next;
}

/** The preferences a person has before choosing any. */
export const DEFAULT_PREFERENCES: MyPreferences = {
  contentFolds: [],
  contentLastList: null,
  editorPanel: "open",
};

/**
 * The server's last answer kept on this device, or none: each preference it
 * holds that reads right, the rest at their defaults.
 */
export function preferencesAnsweredOnDevice(): MyPreferences | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(recallHeldPreference(ANSWERED_ON_DEVICE_KEY) ?? "null");
  } catch {
    // A value written by something else, or corrupted: none kept.
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null) return undefined;
  const kept = parsed as Record<string, unknown>;
  return {
    contentFolds: Array.isArray(kept.contentFolds)
      ? kept.contentFolds.filter(
          (key): key is string => typeof key === "string"
        )
      : [],
    contentLastList:
      typeof kept.contentLastList === "string" ? kept.contentLastList : null,
    editorPanel: kept.editorPanel === "folded" ? "folded" : "open",
  };
}

/** Keep the server's answer on this device, for the next frame drawn. */
function keepAnswer(answer: MyPreferences): void {
  keepHeldPreference(ANSWERED_ON_DEVICE_KEY, JSON.stringify(answer));
}

/** How many changes this page has sent, so only the latest's answer is drawn. */
let sent = 0;

/**
 * Each page's change on its way, settled either way, by its query cache: a
 * change is sent once the one before it has been answered, so the server
 * keeps them in the order the person made them, whatever order requests would
 * otherwise arrive in. None while nothing is on its way, so a change is sent
 * at once.
 */
const writing = new WeakMap<QueryClient, Promise<void>>();

/** Send `write` after the page's change on its way, or at once. */
function inOrder<T>(
  queryClient: QueryClient,
  write: () => Promise<T>
): Promise<T> {
  const before = writing.get(queryClient);
  const sending = before === undefined ? write() : before.then(write);
  const settled = sending.then(
    () => undefined,
    () => undefined
  );
  writing.set(queryClient, settled);
  void settled.then(() => {
    if (writing.get(queryClient) === settled) writing.delete(queryClient);
  });
  return sending;
}

/**
 * Whether an answer asked for in device-memory session `session` is still
 * this person's: one arriving after they signed out is about someone who has
 * left, and is neither drawn nor kept.
 */
function stillTheirs(session: number): boolean {
  return session === deviceMemorySession();
}

/**
 * The device-memory session in which each page last drew an answer of the
 * server's, by its query cache: what the page draws is then the server's, not
 * a change drawn ahead of any answer on defaults or the device's copy. Kept
 * per session, so a person signing in after another starts with none.
 */
const answeredIn = new WeakMap<QueryClient, number>();

/** Whether the page has drawn an answer of the server's for this person. */
function hasDrawnAnAnswer(queryClient: QueryClient): boolean {
  return answeredIn.get(queryClient) === deviceMemorySession();
}

/**
 * Read the person's preferences. The answer is kept on the device unless a
 * change was sent while it was on its way (that change's own answer is newer,
 * and the read is let go, so it is not drawn) or the person signed out.
 */
async function readPreferences(
  queryClient: QueryClient
): Promise<MyPreferences> {
  const before = sent;
  const session = deviceMemorySession();
  const answer = await protectedApi.get<MyPreferences>(MY_PREFERENCES_PATH);
  if (sent === before && stillTheirs(session)) {
    keepAnswer(answer);
    answeredIn.set(queryClient, session);
  }
  return answer;
}

/**
 * The person's preferences. Read once per page: only this person changes
 * them, and a change made on another device is drawn on the next visit
 * rather than moving the page under them.
 *
 * `read: false` is for the frame drawn before the session is known: it draws
 * what this page already has, and sends no read of its own.
 */
export function useMyPreferences({ read = true }: { read?: boolean } = {}) {
  const queryClient = useQueryClient();
  return useQuery({
    queryKey: MY_PREFERENCES_KEY,
    queryFn: () => readPreferences(queryClient),
    enabled: read,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    retry: false,
  });
}

/**
 * Draw `change` now, send it, and draw the answer if it answers the latest.
 * A change made before the server answered builds on what the device kept.
 */
function sendChange(queryClient: QueryClient, change: MyPreferencesChange) {
  // A read still on its way would land after the change and draw it away; the
  // change's own answer carries every preference, so the read is let go.
  void queryClient.cancelQueries(
    { queryKey: MY_PREFERENCES_KEY },
    { revert: false }
  );
  queryClient.setQueryData<MyPreferences>(MY_PREFERENCES_KEY, current =>
    applyPreferencesChange(
      current ?? preferencesAnsweredOnDevice() ?? DEFAULT_PREFERENCES,
      change
    )
  );
  const mine = ++sent;
  const session = deviceMemorySession();
  inOrder(queryClient, () =>
    // Waiting its turn, the change may outlive the person who made it: sent
    // after they signed out, it would change whoever signed in next.
    stillTheirs(session)
      ? protectedApi.patch<{ item: MyPreferences }>(MY_PREFERENCES_PATH, change)
      : Promise.reject(new Error("The person who made this change left."))
  )
    .then(answer => {
      if (mine !== sent || !stillTheirs(session)) return;
      keepAnswer(answer.item);
      queryClient.setQueryData(MY_PREFERENCES_KEY, answer.item);
      answeredIn.set(queryClient, session);
    })
    .catch(() => {
      // Refused or not sent: the change stays drawn, and is not kept. Nothing
      // to say to the person, who sees what they chose, and nothing to retry.
      // Where no answer of the server's is drawn yet (the read was let go for
      // a change, whose own answer never came or was not the latest), the
      // preferences are read once more and the change drawn on them, so the
      // rest are the server's, not defaults or the device's copy.
      if (hasDrawnAnAnswer(queryClient) || mine !== sent) return;
      if (!stillTheirs(session)) return;
      protectedApi
        .get<MyPreferences>(MY_PREFERENCES_PATH)
        .then(fresh => {
          if (mine !== sent || !stillTheirs(session)) return;
          keepAnswer(fresh);
          queryClient.setQueryData(
            MY_PREFERENCES_KEY,
            applyPreferencesChange(fresh, change)
          );
          answeredIn.set(queryClient, session);
        })
        .catch(() => {
          // Not read either: the drawn change stands for the page.
        });
    });
}

/** Change some of the person's preferences; never waits, never throws. */
export function useChangeMyPreferences(): (
  change: MyPreferencesChange
) => void {
  const queryClient = useQueryClient();
  return useCallback(
    (change: MyPreferencesChange) => sendChange(queryClient, change),
    [queryClient]
  );
}

/** The person's preferences as this page draws them now, or none yet. */
export function useDrawnPreferences(): () => MyPreferences | undefined {
  const queryClient = useQueryClient();
  return useCallback(
    () => queryClient.getQueryData<MyPreferences>(MY_PREFERENCES_KEY),
    [queryClient]
  );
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
const SINGLE = routePattern(ROUTES.SINGLE_EDIT);
const VIEW = routePattern(`${ROUTES.CONTENT}/[view]`);

/**
 * The last list a Content panel link opens, as it is kept: a collection's
 * list, a Single or one of the panel's Views; `null` for any other link.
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
  const single = SINGLE.exec(path);
  if (single) return `single:${single[1]}`;
  const view = VIEW.exec(path);
  if (view) return `view:${view[1]}`;
  return null;
}
