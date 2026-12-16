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
 * Sending a change, and reading which list a link opens, are loaded with the
 * first change rather than with the admin's shell: the change is drawn at once
 * either way, and the request follows in order.
 *
 * The frame the admin draws before the server answers (the menu and the
 * outline of a screen) draws from the last answer the server gave on this
 * device for the person last confirmed here, kept under their own id with
 * the admin's other interface preferences, so two people taking turns in one
 * browser each find their own: written only from the server's answer to the
 * latest change or read, forgotten on signing out, held for the page alone
 * where the site turns remembering off.
 * The frame never reads the person's preferences itself: a read it sent
 * before the session is known could send a signed-out person elsewhere.
 */
import {
  type QueryClient,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useCallback, useSyncExternalStore } from "react";

import { protectedApi } from "@admin/lib/api/protectedApi";
import {
  deviceMemorySession,
  keepPersonalPreference,
  onDeviceMemoryChange,
  recallPersonalPreference,
} from "@admin/lib/device-memory/device-memory";

import type * as Sending from "./my-preferences-sending";

/** The path the preferences are read at, and named in the startup request. */
export const MY_PREFERENCES_PATH = "/me/preferences";

export const MY_PREFERENCES_KEY = ["me", "preferences"] as const;

/**
 * The name the device keeps the server's last answer under, for the frame:
 * kept under the person's own id, so two people taking turns in one browser
 * each find their own.
 */
const ANSWERED_ON_DEVICE = "nextly:admin:preferences-answered";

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
 * The server's last answer kept on this device for the person last confirmed
 * here, or none: each preference it holds that reads right, the rest at their
 * defaults. Where the server then confirms someone else, its answer replaces
 * what was drawn.
 */
export function preferencesAnsweredOnDevice(): MyPreferences | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(recallPersonalPreference(ANSWERED_ON_DEVICE) ?? "null");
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

/** Keep the server's answer on this device, for the person's next frame. */
export function keepAnswer(answer: MyPreferences): void {
  keepPersonalPreference(ANSWERED_ON_DEVICE, JSON.stringify(answer));
}

/** How many changes this page has sent, so only the latest's answer is drawn. */
let sent = 0;

/** The number of the latest change this page has sent. */
export function latestChange(): number {
  return sent;
}

/**
 * Whether an answer asked for in device-memory session `session` is still
 * this person's: one arriving after they signed out is about someone who has
 * left, and is neither drawn nor kept.
 */
export function stillTheirs(session: number): boolean {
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
export function hasDrawnAnAnswer(queryClient: QueryClient): boolean {
  return answeredIn.get(queryClient) === deviceMemorySession();
}

/** Who is drawn again when an answer of the server's is drawn. */
const answerDrawnListeners = new Set<() => void>();

function onAnswerDrawn(listener: () => void): () => void {
  answerDrawnListeners.add(listener);
  return () => {
    answerDrawnListeners.delete(listener);
  };
}

/** Note that the page drew an answer of the server's in `session`. */
export function noteAnswerDrawn(queryClient: QueryClient, session: number) {
  answeredIn.set(queryClient, session);
  for (const listener of answerDrawnListeners) listener();
}

/**
 * How many changes each page has sent whose answer, or the read after a
 * refusal, is still on its way: per query cache, as the drawn answer is, and
 * per device-memory session the change was made in.
 *
 * 🔴 Counted by session, so a session that ends while a change is on its way
 * leaves nothing awaited for the next: that change's answer is about someone
 * who has left and is never drawn, and the person signed in next would
 * otherwise wait on it, for good where it never comes.
 */
const changesOnTheirWay = new WeakMap<QueryClient, Map<number, number>>();

function noteChangeOnItsWay(
  queryClient: QueryClient,
  session: number,
  delta: 1 | -1
): void {
  const bySession = changesOnTheirWay.get(queryClient) ?? new Map();
  const count = (bySession.get(session) ?? 0) + delta;
  if (count > 0) bySession.set(session, count);
  else bySession.delete(session);
  changesOnTheirWay.set(queryClient, bySession);
  for (const listener of answerDrawnListeners) listener();
}

/**
 * Whether a change made in this session is on its way while no answer of the
 * server's is drawn for it: what the page draws is then the device's copy
 * with the change on it, and the change's answer, or the read after its
 * refusal, brings the person's own preferences. Once none is on its way, an
 * answer is drawn, or the session has moved on, false.
 */
function changeAwaitingAnswer(queryClient: QueryClient): boolean {
  return (
    !hasDrawnAnAnswer(queryClient) &&
    (changesOnTheirWay.get(queryClient)?.get(deviceMemorySession()) ?? 0) > 0
  );
}

/** Who is told when a change's wait may have ended: an answer, or a session moving. */
function onChangeAwaitingMoves(listener: () => void): () => void {
  const stopAnswers = onAnswerDrawn(listener);
  const stopSessions = onDeviceMemoryChange(listener);
  return () => {
    stopAnswers();
    stopSessions();
  };
}

/**
 * `changeAwaitingAnswer` for a component, drawn again as a change sets out,
 * settles, an answer is drawn, or the session moves.
 */
export function useChangeAwaitingAnswer(): boolean {
  const queryClient = useQueryClient();
  const read = () => changeAwaitingAnswer(queryClient);
  return useSyncExternalStore(onChangeAwaitingMoves, read, read);
}

/**
 * `hasDrawnAnAnswer` for a component, which is drawn again once an answer is
 * drawn. Reading the flag alone is not enough: an answer the same as the
 * change already on screen keeps the query's data as it was, so nothing the
 * query reports changes and no reader of it is drawn again.
 */
export function useHasDrawnAnAnswer(): boolean {
  const queryClient = useQueryClient();
  const read = () => hasDrawnAnAnswer(queryClient);
  return useSyncExternalStore(onAnswerDrawn, read, read);
}

/**
 * What sends changes and reads links, loaded once, with the first change:
 * one promise, so every change waits on the same load and is handed on in
 * the order it was made.
 */
let sending: Promise<typeof Sending> | undefined;

function loadSending(): Promise<typeof Sending> {
  sending ??= import("./my-preferences-sending");
  return sending;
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
  noteChangeOnItsWay(queryClient, session, 1);
  void loadSending()
    .then(
      module => module.sendDrawnChange(queryClient, change, mine, session),
      () => {
        // Not loaded (the admin was updated, or the network dropped): the
        // change stays drawn and is not kept, as a refused one.
      }
    )
    // Settled however it went: answered, refused and read again, or neither.
    .finally(() => noteChangeOnItsWay(queryClient, session, -1));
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

/**
 * Keep the list, Single or View the link `href` opens as the person's last
 * one, unless it is already: what the link opens is read once what sends
 * changes has loaded, so the click is never stopped or delayed. A click whose
 * person signed out before then is not kept: it is not the next person's.
 */
export function useKeepLastListOf(): (href: string) => void {
  const queryClient = useQueryClient();
  return useCallback(
    (href: string) => {
      const session = deviceMemorySession();
      void loadSending().then(
        module => {
          if (!stillTheirs(session)) return;
          const lastList = module.lastListOfHref(href);
          const drawn =
            queryClient.getQueryData<MyPreferences>(MY_PREFERENCES_KEY);
          if (lastList === null || drawn?.contentLastList === lastList) return;
          sendChange(queryClient, { contentLastList: lastList });
        },
        () => {
          // Not loaded: the last list is not kept for this click.
        }
      );
    },
    [queryClient]
  );
}
