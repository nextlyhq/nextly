"use client";

/**
 * The admin's one answer to "is there a session, and is the installation set
 * up yet".
 *
 * Extracted so the route guard and the data providers ask the SAME query rather
 * than each verifying separately. Two verifications of one fact drift — and
 * here they would drift silently, because both would be right about the server
 * and wrong about each other, leaving a provider acting on a session the guard
 * had already replaced.
 *
 * Sharing the key is what makes it one request: a second caller mounting with
 * this key reads the same cache entry instead of issuing another `/auth/session`.
 *
 * @module hooks/queries/useAuthSession
 */
import {
  type QueryClient,
  useQuery,
  type UseQueryResult,
} from "@tanstack/react-query";

import { abandonStartupRequest } from "@admin/lib/api/startup-request";
import {
  invalidateSessionCache,
  SessionUnavailableError,
  sessionStanding,
} from "@admin/lib/auth/session";
import {
  readSetupState,
  resetSetupStatusCache,
} from "@admin/lib/auth/setup-status";

/** The cache key every reader of the session shares. */
export const authSessionKey = ["auth", "session"] as const;

export interface AuthSession {
  /** Whether the installation has completed first-run setup. */
  isSetup: boolean;
  /** Whether this browser currently holds a valid session. */
  isAuthenticated: boolean;
  /** Whether the signed-in account holds any role; false when signed out. */
  hasRole: boolean;
  /** The signed-in account's email; null when signed out. */
  email: string | null;
}

async function verifyAuth(): Promise<AuthSession> {
  const setup = await readSetupState();
  // An installation with no setup has no session to check, and asking anyway
  // would report "not authenticated" for a reason that is not about the caller.
  if (setup.answered && !setup.isSetup) {
    return {
      isSetup: false,
      isAuthenticated: false,
      hasRole: false,
      email: null,
    };
  }
  // Throws SessionUnavailableError when the server could not answer, which
  // leaves the query in its error state rather than reporting "signed out".
  const standing = await sessionStanding();
  const { isAuthenticated } = standing;
  // A signed-in user means setup is done whatever setup-status said. Signed
  // out with setup unanswered, the visitor could belong on login or on setup,
  // and guessing login would strand the very first visitor of a new install.
  if (!setup.answered && !isAuthenticated) {
    throw new SessionUnavailableError(null);
  }
  return { isSetup: true, ...standing };
}

/**
 * Retries a server that could not answer, twice; never a definite answer.
 * Nor a 429: the server named how long to wait, and asking again on the
 * query's own quicker schedule would only spend more of the limit that
 * refused it. The guard waits as told, then asks again.
 */
function retrySessionCheck(failureCount: number, error: Error): boolean {
  return (
    error instanceof SessionUnavailableError &&
    error.status !== 429 &&
    failureCount < 2
  );
}

/**
 * The session, as one shared query.
 *
 * An unauthenticated answer is an ANSWER rather than a failure, so it is never
 * retried: that would delay every anonymous surface behind a result already
 * known. Only a server that could not answer is retried ({@link retrySessionCheck}).
 */
export function useAuthSession(): UseQueryResult<AuthSession> {
  return useQuery({
    queryKey: authSessionKey,
    queryFn: verifyAuth,
    staleTime: 5 * 60 * 1000, // don't re-verify on every navigation
    gcTime: 10 * 60 * 1000,
    retry: retrySessionCheck,
    refetchOnWindowFocus: false,
    refetchOnMount: false, // trust the cache within staleTime
  });
}

/**
 * Asks the server again with a new request, even while one is still out.
 *
 * A plain refetch joins the request already in flight when the query has no
 * data yet, and that is exactly the request a starting server is holding, so
 * "Try again" would only reset the message. Cancelling first makes the
 * refetch start a request of its own. Setup status keeps its own pending
 * request for every reader to share, so it is dropped too, or a hung
 * setup-status request would be joined the same way.
 */
export async function restartSessionCheck(
  queryClient: QueryClient
): Promise<void> {
  await queryClient.cancelQueries({ queryKey: authSessionKey });
  resetSetupStatusCache();
  // A startup request that has not answered would hold the retry's session
  // read too; the retry asks the server afresh instead.
  abandonStartupRequest();
  await queryClient.refetchQueries({ queryKey: authSessionKey });
}

/**
 * End this browser's view of its session once the server has ended it, as a
 * change of the person's own password does: the remembered session is
 * dropped, and the shared query asks the server again, which answers signed
 * out. Done whether or not the sign-out that follows reaches the server, so
 * neither the guards nor the sign-in page act on a session that is gone.
 */
export function endSessionView(queryClient: QueryClient): void {
  invalidateSessionCache();
  void queryClient.invalidateQueries({ queryKey: authSessionKey });
}
