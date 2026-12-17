/**
 * What the admin remembers for the signed-in person wherever they sign in:
 * the Content panel's folds, the list they last opened from it, whether
 * editors show the panel, and whether Media draws its grid or its list. Read
 * from and written to the server (`/me/preferences`), so a second device
 * draws the admin as they left it.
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

import {
  type AuthSession,
  authSessionKey,
} from "@admin/hooks/queries/useAuthSession";
import { protectedApi } from "@admin/lib/api/protectedApi";
import { peekStartupAnswer } from "@admin/lib/api/startup-request";
import { sessionOfBody, signedInEmail } from "@admin/lib/auth/session";
import {
  confirmedPerson,
  deviceMemorySession,
  keepPersonalPreference,
  onDeviceMemoryChange,
  recallPersonalPreference,
  sessionsEnded,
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
  /** Whether Media draws its items as a grid or as a list. */
  mediaView: "grid" | "list";
}

/** A change to some of them; each fold names whether it now differs. */
export interface MyPreferencesChange {
  contentFolds?: Record<string, boolean>;
  contentLastList?: string;
  editorPanel?: "open" | "folded";
  mediaView?: "grid" | "list";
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
  if (change.mediaView !== undefined) next.mediaView = change.mediaView;
  return next;
}

/** The preferences a person has before choosing any. */
export const DEFAULT_PREFERENCES: MyPreferences = {
  contentFolds: [],
  contentLastList: null,
  editorPanel: "open",
  mediaView: "grid",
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
  return preferencesFrom(parsed);
}

/**
 * The preferences an answer of the server's holds, read field by field: each
 * that reads right, the rest at their defaults; none where it is no object.
 */
function preferencesFrom(parsed: unknown): MyPreferences | undefined {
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
    mediaView: kept.mediaView === "list" ? "list" : "grid",
  };
}

/**
 * The person's preferences as the startup request answered them, read where
 * it already has, without waiting or taking them (`peekStartupAnswer`): for a
 * screen's first render, made as the session is confirmed from that same
 * answer, which can then draw them rather than wait a turn for its own read
 * (which still takes them, as before).
 *
 * Only while the startup request's session is the person this page has
 * confirmed: its session names the same signed-in email. After a sign-out, or
 * another person signing in on the same page, it answers none, so nobody is
 * drawn another person's preferences; nor where the startup request did not
 * carry them.
 */
export function preferencesFromStartup(
  queryClient: QueryClient
): MyPreferences | undefined {
  const confirmed = queryClient.getQueryData<AuthSession>(authSessionKey);
  const body = peekStartupAnswer("/auth/session");
  const email =
    typeof body === "object" && body !== null
      ? signedInEmail(sessionOfBody(body))
      : null;
  if (
    confirmed?.isAuthenticated !== true ||
    email === null ||
    email !== confirmed.email
  ) {
    return undefined;
  }
  return preferencesFrom(peekStartupAnswer(MY_PREFERENCES_PATH));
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

/**
 * Who follows the page drawing an answer of the server's: an answer equal to
 * what was drawn ahead of it changes nothing in the query's data, so whoever
 * waits for the server's word is told here instead.
 */
const answerListeners = new Set<() => void>();

/** Whether the page has drawn an answer of the server's for this person. */
export function hasDrawnAnAnswer(queryClient: QueryClient): boolean {
  return answeredIn.get(queryClient) === deviceMemorySession();
}

/** Note that the page drew an answer of the server's in `session`. */
export function noteAnswerDrawn(queryClient: QueryClient, session: number) {
  answeredIn.set(queryClient, session);
  for (const listener of [...answerListeners]) listener();
}

/**
 * Call `listener` whenever the page draws an answer of the server's
 * ({@link noteAnswerDrawn}). Returns the unsubscribe; with
 * {@link hasDrawnAnAnswer}, the pair `useSyncExternalStore` takes.
 */
export function onAnswerDrawn(listener: () => void): () => void {
  answerListeners.add(listener);
  return () => {
    answerListeners.delete(listener);
  };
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
  for (const listener of [...answerListeners]) listener();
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
 * The query clients this page drew the person's preferences in, since their
 * session last moved; and the session and count of ended sessions last seen.
 */
const clientsDrawing = new Set<QueryClient>();
let sessionSeen: number | undefined;
let endedSeen = 0;
let followingSessions = false;

/**
 * Follow the person's session for `queryClient`: when it ends, or passes to
 * someone else, the preferences the page drew are the last session's, and go
 * (`sessionMoved`). Followed from the module rather than from a screen, since
 * a session ending signed in again in place unmounts every screen first.
 */
function followSession(queryClient: QueryClient): void {
  clientsDrawing.add(queryClient);
  sessionSeen ??= deviceMemorySession();
  if (followingSessions) return;
  followingSessions = true;
  endedSeen = sessionsEnded();
  onDeviceMemoryChange(sessionMoved);
}

/**
 * The session moved: each client's preferences are taken down to none, so no
 * reader draws the last session's, and a screen mounted next reads the
 * person's own. Where the session ended, nothing is read now, as nobody is
 * signed in; where another person was confirmed, the screens still drawing
 * read theirs at once.
 */
function sessionMoved(): void {
  const session = deviceMemorySession();
  if (session === sessionSeen) return;
  sessionSeen = session;
  const ended = sessionsEnded() !== endedSeen;
  endedSeen = sessionsEnded();
  for (const queryClient of clientsDrawing) {
    if (ended) {
      queryClient
        .getQueryCache()
        .find({ queryKey: MY_PREFERENCES_KEY, exact: true })
        ?.reset();
    } else {
      void queryClient.resetQueries({
        queryKey: MY_PREFERENCES_KEY,
        exact: true,
      });
    }
  }
  clientsDrawing.clear();
}

/**
 * Say, on the query itself, that the person's preferences could not be read
 * for change number `mine`: the first read was let go for a change, and
 * neither that change's answer nor a read since came (the route refused, or
 * what sends changes did not load). The query is settled in error, keeping
 * what it draws, so a screen waiting for the person's own answer can stop
 * waiting; only while no answer of the server's is drawn for this person and
 * `mine` is the latest change. A later answer of the server's settles it again.
 */
export function notePreferencesUnread(
  queryClient: QueryClient,
  mine: number,
  session: number
): void {
  if (mine !== sent || !stillTheirs(session) || hasDrawnAnAnswer(queryClient)) {
    return;
  }
  queryClient
    .getQueryCache()
    .find({ queryKey: MY_PREFERENCES_KEY, exact: true })
    ?.setState({
      status: "error",
      fetchStatus: "idle",
      error: new Error("The person's preferences could not be read."),
      errorUpdatedAt: Date.now(),
    });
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
    // Stored before anyone is told it was drawn, so a screen told reads this
    // answer rather than what the query held before it.
    queryClient.setQueryData(MY_PREFERENCES_KEY, answer);
    noteAnswerDrawn(queryClient, session);
  }
  return answer;
}

/**
 * The person's preferences. Read once per page and session: only this person
 * changes them, and a change made on another device is drawn on the next
 * visit rather than moving the page under them. A session that ends, or
 * passes to someone else, takes what was read with it (`followSession`).
 *
 * `read: false` is for the frame drawn before the session is known: it draws
 * what this page already has, and sends no read of its own.
 */
export function useMyPreferences({ read = true }: { read?: boolean } = {}) {
  const queryClient = useQueryClient();
  followSession(queryClient);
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
  followSession(queryClient);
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
  const person = confirmedPerson();
  noteChangeOnItsWay(queryClient, session, 1);
  void loadSending()
    .then(
      module =>
        module.sendDrawnChange(queryClient, change, mine, session, person),
      () => {
        // Not loaded (the admin was updated, or the network dropped): the
        // change stays drawn and is not kept, as a refused one, and where no
        // answer of the server's is drawn, the preferences were never read.
        notePreferencesUnread(queryClient, mine, session);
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
