"use client";

import { useQueryClient } from "@tanstack/react-query";
import type React from "react";
import { useEffect, useState } from "react";

import {
  AdminBusy,
  AdminNoRole,
  AdminNotStarted,
  AdminUnavailable,
  type ServerBusyWait,
} from "@admin/components/guards/AdminPending";
import { ROUTES } from "@admin/constants/routes";
import {
  restartSessionCheck,
  useAuthSession,
} from "@admin/hooks/queries/useAuthSession";
import { useLogout } from "@admin/hooks/useLogout";
import {
  holdLoginRedirect,
  redirectToLogin,
  refreshAccessToken,
} from "@admin/lib/api/refreshInterceptor";
import { signInAddress } from "@admin/lib/auth/return-address";
import {
  getCurrentUserId,
  invalidateSessionCache,
  SessionUnavailableError,
} from "@admin/lib/auth/session";
import {
  announceSignedOut,
  forgetPerson,
  hasSignedInHere,
  onSignedOutElsewhere,
  rememberSignedInHere,
} from "@admin/lib/device-memory/device-memory";
import { confirmDeviceMemory } from "@admin/lib/device-memory/server-answer";
import { navigateTo } from "@admin/lib/navigation";

interface PrivateRouteProps {
  /**
   * The admin's frame around the screen, given whether the server has
   * confirmed the session. Called with `false` while the session is checked
   * in a browser that has signed in here before, so the frame paints at once;
   * what it draws then must show none of the reader's data. Called with
   * `true` once the server has confirmed the session.
   */
  children: (sessionConfirmed: boolean) => React.ReactNode;
  /**
   * The sign-in form, drawn in place for a browser with no record of signing
   * in here, while the session is checked and after the server says there is
   * none. In place rather than at the sign-in address, so what a visitor
   * types while the server starts is kept when its answer arrives.
   */
  signIn: React.ReactNode;
}

/**
 * Where an unusable session has to send the visitor, or `null` when it is
 * usable.
 *
 * One answer, read by both the effect that navigates and the placeholder that
 * says where it is going. They used to decide separately from the same fields,
 * which is two implementations of one question: a change to either could send
 * someone to setup while telling them they were going to login.
 */
function redirectFor(session: {
  isSetup: boolean;
  isAuthenticated: boolean;
}): { path: string; destination: string } | null {
  if (!session.isSetup) return { path: ROUTES.SETUP, destination: "setup" };
  if (!session.isAuthenticated)
    return { path: ROUTES.LOGIN, destination: "login" };
  return null;
}

/** The themed placeholder shown for the moment before the browser moves. */
function RedirectNotice({ destination }: { destination: string }) {
  return (
    <div className="min-h-screen flex items-center justify-center bg-background">
      <p className="text-muted-foreground dark:text-muted-foreground">
        Redirecting to {destination}...
      </p>
    </div>
  );
}

/** What the guard draws: one answer, read from the session's state. */
type GuardScreen =
  | "unavailable"
  | "busy"
  | "no-role"
  | "screen"
  | "frame"
  | "sign-in"
  | "redirecting";

/**
 * Which of the guard's screens the session's state calls for, in order: a
 * server that could not answer (busy, when it was up and asked the admin to
 * wait), a confirmed session, then, while nothing is
 * decided, the frame for a browser that has signed in here and the sign-in
 * form for any other, the form kept in place once the server says there is no
 * session, and otherwise the move to where the answer sends the visitor.
 */
function guardScreen(state: {
  /** The server could not answer, after the query's own retries. */
  unavailable: boolean;
  /** A server that refused with a 429, and how long it asked to wait. */
  busy: ServerBusyWait | null;
  settled: boolean;
  confirmed: boolean;
  /** The confirmed session's account holds a role. */
  hasRole: boolean;
  signedInHere: boolean;
  signInInPlace: boolean;
}): GuardScreen {
  if (state.unavailable) {
    return state.busy === null ? "unavailable" : "busy";
  }
  // A session the server confirmed, of an account with no role: nothing here
  // is its to do, so it is told so instead of being shown the staff screens.
  if (state.confirmed) return state.hasRole ? "screen" : "no-role";
  // Nothing decided yet: the frame, with nothing in it read from the server,
  // or the sign-in form, the screen right for anyone, which can be filled in
  // while the server starts.
  if (!state.settled) return state.signedInHere ? "frame" : "sign-in";
  return state.signInInPlace ? "sign-in" : "redirecting";
}

/** What the guard reads from the session query, decided once per render. */
interface GuardReading {
  screen: GuardScreen;
  /** Where a settled answer that is not a session sends the visitor. */
  redirect: { path: string; destination: string } | null;
  /** The visitor stays on the sign-in form drawn here. */
  signInInPlace: boolean;
  /** The server's answer on the session; null until it has one. */
  isAuthenticated: boolean | null;
  /** The signed-in account's email, for the no-role screen. */
  email: string | null;
  /** The busy server's refusal, for the busy screen. */
  busy: ServerBusyWait | null;
  /** Why Nextly could not start, where the server said so; otherwise null. */
  notStarted: string | null;
}

/** Why Nextly could not start, when the query failed with the server saying so. */
function notStartedReason(error: unknown): string | null {
  return error instanceof SessionUnavailableError ? error.startFailure : null;
}

/**
 * Whether the query's error is a busy server's 429 with the wait it named.
 * The error itself is the wait, so each refusal keeps its own identity.
 */
function isBusyRefusal(
  error: unknown
): error is SessionUnavailableError & ServerBusyWait {
  return (
    error instanceof SessionUnavailableError &&
    error.status === 429 &&
    error.retryAfterSeconds !== null
  );
}

/** The busy server's refusal the query failed with, or null for any other failure. */
function busyRefusal(error: unknown): ServerBusyWait | null {
  return isBusyRefusal(error) ? error : null;
}

/**
 * The guard's reading of the shared session query.
 *
 * Only acted on once the query has DEFINITIVELY resolved with data. In React
 * Query v5 `isLoading` can be false while data is still undefined — an error
 * state, or a transient one during a route transition — and redirecting from
 * there sends the visitor to LOGIN on a result that never arrived, which
 * loops against PublicRoute.
 */
function readGuard(
  query: ReturnType<typeof useAuthSession>,
  signedInHere: boolean
): GuardReading {
  const { data, status, fetchStatus, error } = query;
  const busy = busyRefusal(error);
  const notStarted = notStartedReason(error);
  const session = status === "success" ? data : undefined;
  const redirect = session ? redirectFor(session) : null;
  // A visitor already on the sign-in form stays on it when the server says
  // there is no session, rather than being moved to the same form at another
  // address with what they typed thrown away.
  const signInInPlace =
    !signedInHere && redirect !== null && redirect.path === ROUTES.LOGIN;
  return {
    screen: guardScreen({
      unavailable: status === "error" && fetchStatus !== "fetching",
      busy,
      settled: session !== undefined,
      confirmed: session !== undefined && redirect === null,
      // Only a session that says it holds no role is role-less: one that does
      // not say is drawn as before, and the server refuses what it may not do.
      hasRole: session?.hasRole !== false,
      signedInHere,
      signInInPlace,
    }),
    redirect,
    signInInPlace,
    isAuthenticated: session ? session.isAuthenticated : null,
    email: session?.email ?? null,
    busy,
    notStarted,
  };
}

/**
 * The device memory follows the server's answer: on a confirmed session the
 * record is kept and what was remembered is checked against the versions the
 * server serves; when the server says there is none, the session ended, and
 * everything remembered about the person goes, in every open tab. Signed out
 * in another tab, this one goes to the sign-in page too rather than drawing a
 * person who left.
 */
function useDeviceMemory(isAuthenticated: boolean | null): void {
  useEffect(() => {
    if (isAuthenticated === true) {
      rememberSignedInHere();
      // Handed the lookup rather than its result, so the answer is tied to
      // the session this page is in now: a sign-out before the id arrives
      // leaves it unapplied.
      void confirmDeviceMemory(getCurrentUserId()).catch(() => {
        // No user id after all: nothing is labelled, so nothing is written.
      });
    }
    if (isAuthenticated === false && forgetPerson()) announceSignedOut();
  }, [isAuthenticated]);

  useEffect(
    () =>
      onSignedOutElsewhere(() => {
        invalidateSessionCache();
        redirectToLogin();
      }),
    []
  );
}

export function PrivateRoute({
  children,
  signIn,
}: PrivateRouteProps): React.JSX.Element {
  // The shared session query, not a second verification of the same fact. The
  // data providers read this same key, so a session is fetched once and every
  // reader of it agrees.
  const query = useAuthSession();
  const queryClient = useQueryClient();
  // Read once per visit: it chooses the first screen, and the answer below
  // decides everything after it.
  const [signedInHere] = useState(hasSignedInHere);
  const {
    screen,
    redirect,
    signInInPlace,
    isAuthenticated,
    email,
    busy,
    notStarted,
  } = readGuard(query, signedInHere);

  useDeviceMemory(isAuthenticated);

  useEffect(() => {
    if (!redirect || signInInPlace) return;
    // To sign-in, asked to come back here: a visitor whose session ended
    // returns to this page, its query included, rather than to the dashboard.
    navigateTo(
      redirect.path === ROUTES.LOGIN ? signInAddress() : redirect.path
    );
  }, [redirect, signInInPlace]);

  const retry = () => void restartSessionCheck(queryClient);
  const logout = useLogout();
  // The roles a session names are those its access token was minted with, so
  // a role given since only shows once the token is minted again: refreshed
  // first, and the session read afresh rather than from the cached answer.
  const checkRoleAgain = async () => {
    await refreshAccessToken();
    invalidateSessionCache();
    await restartSessionCheck(queryClient);
  };

  // While the sign-in form is drawn here, a background query refused for
  // want of a session leaves the visitor on it rather than moving them to the
  // sign-in page, which would draw the form afresh and lose what they typed.
  const signInShown = screen === "sign-in";
  useEffect(
    () => (signInShown ? holdLoginRedirect() : undefined),
    [signInShown]
  );

  return (
    <GuardScreenView
      screen={screen}
      draw={children}
      signIn={signIn}
      onRetry={retry}
      onCheckRoleAgain={() => void checkRoleAgain()}
      onSignOut={() => void logout()}
      email={email}
      busy={busy}
      notStarted={notStarted}
      destination={redirect?.destination ?? "login"}
    />
  );
}

/**
 * A server that could not answer the session: the reason Nextly could not
 * start where the server gave one, which only a server outside production
 * does, and otherwise that the admin cannot reach it.
 */
function ServerNotServing({
  notStarted,
  onRetry,
}: {
  notStarted: string | null;
  onRetry: () => void;
}): React.JSX.Element {
  return notStarted === null ? (
    <AdminUnavailable onRetry={onRetry} />
  ) : (
    <AdminNotStarted reason={notStarted} onRetry={onRetry} />
  );
}

/**
 * Draws the screen `guardScreen` chose. Its own component, so the guard
 * decides and this draws, each simple enough to read whole.
 */
function GuardScreenView({
  screen,
  draw,
  signIn,
  onRetry,
  onCheckRoleAgain,
  onSignOut,
  email,
  busy,
  notStarted,
  destination,
}: {
  screen: GuardScreen;
  draw: PrivateRouteProps["children"];
  signIn: React.ReactNode;
  onRetry: () => void;
  onCheckRoleAgain: () => void;
  onSignOut: () => void;
  /** The signed-in account's email, for the no-role screen. */
  email: string | null;
  /** The busy server's refusal, for the busy screen. */
  busy: ServerBusyWait | null;
  /** Why Nextly could not start, where the server said so; otherwise null. */
  notStarted: string | null;
  /** Where a settled answer that is not a session sends the visitor. */
  destination: string;
}): React.JSX.Element {
  switch (screen) {
    case "unavailable":
      return <ServerNotServing notStarted={notStarted} onRetry={onRetry} />;
    case "busy":
      // Chosen only with a refusal in hand; the check keeps the type honest.
      return busy ? (
        <AdminBusy wait={busy} onRetry={onRetry} />
      ) : (
        <AdminUnavailable onRetry={onRetry} />
      );
    case "no-role":
      return (
        <AdminNoRole
          email={email}
          onCheckAgain={onCheckRoleAgain}
          onSignOut={onSignOut}
        />
      );
    case "screen":
      return <>{draw(true)}</>;
    case "frame":
      return <>{draw(false)}</>;
    case "sign-in":
      // The form makes its own offer to ask again when the server holds it,
      // wherever it is drawn, the sign-in page included.
      return <>{signIn}</>;
    case "redirecting":
      return <RedirectNotice destination={destination} />;
  }
}
