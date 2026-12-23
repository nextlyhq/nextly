/**
 * Where a command line's sign-in waits between being started and being
 * approved, denied or finished: one record per sign-in, kept for minutes.
 *
 * Every secret in a record is a hash. A browser sign-in's exchange code and
 * a phone sign-in's poll token carry 256 random bits and are kept as their
 * SHA-256; the short code a person types carries about 34, so it is kept as
 * an HMAC under a key derived from the site's secret, and a copy of the
 * database cannot recover it by trying every code.
 *
 * Deciding and spending are conditional writes of one record, so of two
 * callers racing, on any instance, exactly one wins.
 *
 * @module auth/cli-sign-in/store
 */

/** How the command line is signing in. */
export type CliSignInFlow = "browser" | "phone";

/** One waiting sign-in, as the store keeps it. Times are milliseconds. */
export interface CliSignInRequestRow {
  /** `ncr_` and 32 hex digits. A browser sign-in's page address names it. */
  id: string;
  flow: CliSignInFlow;
  /** Browser: the PKCE challenge the exchange must answer. */
  codeChallenge: string | null;
  /** Browser: the command line's loopback listener. */
  redirectUri: string | null;
  /** Browser: the command line's state, sent back with the code. */
  state: string | null;
  /** Phone: the HMAC of the short code. */
  userCodeHash: string | null;
  /** Phone: the SHA-256 of the token the command line polls with. */
  pollTokenHash: string | null;
  /** What the command line said it runs on, for the page to show. */
  machine: string | null;
  system: string | null;
  /** Roughly where the sign-in was started from, when known. */
  place: string | null;
  createdAt: number;
  expiresAt: number;
  /** Who approved it, and when. */
  approvedBy: string | null;
  approvedAt: number | null;
  /**
   * The approver's session epoch when they approved. The sign-in is made
   * only while it still stands: ending the person's sessions before the
   * command line finishes ends the approval with them.
   */
  approverSessionEpoch: number | null;
  deniedAt: number | null;
  /** Browser: the SHA-256 of the code the browser carries back, once approved. */
  exchangeCodeHash: string | null;
  /** When the command line finished it, so it is never finished twice. */
  spentAt: number | null;
}

/** An approval or a denial, as {@link CliSignInRequestStore.decide} records it. */
export type CliSignInDecision =
  | {
      approvedBy: string;
      approvedAt: number;
      approverSessionEpoch: number;
      exchangeCodeHash: string | null;
    }
  | { deniedAt: number };

export interface CliSignInRequestStore {
  /**
   * Keep a new sign-in. False when its code hash is already held by another
   * sign-in, so the caller draws another code; any other failure throws.
   */
  insert(row: CliSignInRequestRow): Promise<boolean>;
  find(id: string): Promise<CliSignInRequestRow | null>;
  /** The live, undecided phone sign-in whose short code has this hash. */
  findByUserCodeHash(
    hash: string,
    now: number
  ): Promise<CliSignInRequestRow | null>;
  /**
   * Record an approval or a denial, only while the sign-in is undecided and
   * not past its end. False when it was not.
   */
  decide(
    id: string,
    decision: CliSignInDecision,
    now: number
  ): Promise<boolean>;
  /**
   * Mark an approved sign-in finished, only while it is unspent and not past
   * its end. False when it was not.
   */
  spend(id: string, now: number): Promise<boolean>;
  /** Remove sign-ins that ended before `before`. */
  sweep(before: number): Promise<number>;
}
