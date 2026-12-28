import type { AccountStatus } from "../flows/account-status";
import type { InvitationData } from "../flows/invitations";
import type { SignedInAccount } from "../flows/sessions";
import type { CookieKind, CookieWrite } from "../http/cookies";
import type { LinkPage } from "../http/link-arrival";

/**
 * A visitor as the server functions see them: the limiter's key for their
 * network address, and the plugin's cookies their browser holds. Read it
 * from a request with `visitorFrom`; nothing in it is ever trusted beyond
 * finding what it names.
 *
 * @experimental
 */
export interface AccountVisitor {
  /** The limiter's key for the visitor's network address, or null where core cannot read one. */
  readonly client: string | null;
  /** The session cookie's token, or null. */
  readonly sessionToken: string | null;
  /** The known-browser cookie's tokens, at most ten. */
  readonly knownTokens: readonly string[];
  /** The sign-up cookie's token, or null. */
  readonly signUpToken: string | null;
}

/**
 * The cookies a server function may set or clear. The CSRF cookie is not
 * among them: only the REST endpoints use it.
 *
 * @experimental
 */
export type AccountCookie = Exclude<CookieKind, "csrf">;

/**
 * One cookie the caller sets or clears after a server function, which never
 * writes a cookie itself. `cookieWrite` turns it into a name, a value and
 * the attributes a cookie store takes.
 *
 * @experimental
 */
export type AccountCookieChange =
  | {
      readonly cookie: AccountCookie;
      readonly action: "set";
      readonly value: string;
      readonly expiresAt: Date;
    }
  | { readonly cookie: AccountCookie; readonly action: "clear" };

/**
 * What every server function that changes something answers: a sentence a
 * page may show, and the cookies to set or clear, in order. A refusal is
 * thrown instead, as a `NextlyError` with one of the plugin's stable codes.
 *
 * @experimental
 */
export interface AccountOutcome {
  readonly message: string;
  readonly cookies: readonly AccountCookieChange[];
}

/** The visitor a server function acts for. */
interface ForVisitor {
  readonly visitor: AccountVisitor;
}

/** The account the site's own code acts on, by its id. */
interface ForAccount {
  readonly accountId: string;
}

/** A link's token from an email, spent by the function it is handed to. */
interface WithToken {
  readonly token: string;
}

/**
 * Verifies an address by its link's token, or by the address and its typed
 * code. With `password`, in a browser other than the one that signed up.
 *
 * @experimental
 */
export type VerifyAddressInput = ForVisitor & {
  readonly password?: string;
} & (WithToken | { readonly address: string; readonly code: string });

/**
 * Confirms an address change by its link's token, or by its typed code,
 * inside the session that asked for it.
 *
 * @experimental
 */
export type ConfirmAddressChangeInput = ForVisitor &
  (WithToken | { readonly code: string });

/**
 * An invitation as `invite` answers it: its token, the link on the site's
 * invitation page that carries it, and when it stops working. The same
 * whether or not the address already has an account.
 *
 * @experimental
 */
export interface InvitationIssued {
  readonly token: string;
  readonly link: string;
  readonly expiresAt: Date;
}

/**
 * An accepted invitation: the session and known-browser cookies to set, the
 * account made, and the data the site invited with, to tie the account to
 * a record of its own.
 *
 * @experimental
 */
export type AcceptedInvitation = AccountOutcome & {
  readonly account: {
    readonly id: string;
    readonly address: string;
    readonly name: string;
  };
  readonly data: InvitationData | null;
};

/**
 * The plugin's typed server functions: every action a visitor takes on
 * their account, the same ones the REST endpoints offer. Each takes the
 * visitor's cookies as input and answers the cookies to change, so the
 * caller owns reading and writing them; none checks where a request came
 * from, so a caller acting on a browser's request checks its origin first
 * (`checkOrigin`).
 *
 * @experimental
 */
export interface AccountsServer {
  /** Signs up. A taken address is answered exactly as a free one. */
  signUp(
    input: ForVisitor & {
      readonly name: string;
      readonly address: string;
      readonly password: string;
    }
  ): Promise<AccountOutcome>;
  /** Verifies an address; `signedIn` says whether it started a session. */
  verifyAddress(
    input: VerifyAddressInput
  ): Promise<AccountOutcome & { readonly signedIn: boolean }>;
  /** Sends the verification email again, if the address needs it. */
  resendVerification(
    input: ForVisitor & { readonly address: string }
  ): Promise<AccountOutcome>;
  /** "This wasn't me": removes an unverified account made with the address. */
  removeUnverifiedAccount(input: WithToken): Promise<AccountOutcome>;
  /** Signs in, setting the session and known-browser cookies. */
  signIn(
    input: ForVisitor & { readonly address: string; readonly password: string }
  ): Promise<AccountOutcome>;
  /** Ends this session alone. Signed out already is not a refusal. */
  signOut(input: ForVisitor): Promise<AccountOutcome>;
  /** Ends every session of the account. */
  signOutEverywhere(input: ForVisitor): Promise<AccountOutcome>;
  /** Sends a reset link, if the address has an account. */
  requestPasswordReset(
    input: ForVisitor & { readonly address: string }
  ): Promise<AccountOutcome>;
  /** Sets a new password from a reset link; nobody is signed in by it. */
  resetPassword(
    input: ForVisitor & WithToken & { readonly password: string }
  ): Promise<AccountOutcome>;
  /** Changes the signed-in account's password, given the current one. */
  changePassword(
    input: ForVisitor & {
      readonly currentPassword: string;
      readonly newPassword: string;
    }
  ): Promise<AccountOutcome>;
  /** Asks to change the signed-in account's address, given its password. */
  changeAddress(
    input: ForVisitor & {
      readonly currentPassword: string;
      readonly newAddress: string;
    }
  ): Promise<AccountOutcome>;
  /** Confirms an address change, inside the session that asked for it. */
  confirmAddressChange(
    input: ConfirmAddressChangeInput
  ): Promise<AccountOutcome>;
  /** Cancels an address change, from the old address's link. */
  cancelAddressChange(input: WithToken): Promise<AccountOutcome>;
  /** Deletes the signed-in account, given its password. */
  deleteAccount(
    input: ForVisitor & { readonly currentPassword: string }
  ): Promise<AccountOutcome>;
  /** The signed-in account, or null. */
  currentAccount(input: ForVisitor): Promise<SignedInAccount | null>;

  /**
   * For the site's own code, never a visitor's request: invites an address,
   * whether sign-up is open or closed. The link is for that address alone,
   * good for the site's `invitationLinkDays`, spent once, and replaces any
   * earlier invitation to it. Unless `sendEmail` is false, the plugin emails
   * it, or, to an address that already has an account, a note to sign in
   * instead. Either way it answers alike, so it shows nobody whether an
   * address has an account. `data`, a flat record of plain values, comes
   * back when the invitation is accepted. Counted against the address, and
   * `visitor`'s client where one is given, as every emailing request is.
   *
   * @throws `ACCOUNTS_INVALID_INPUT` (`data.reason`), `ACCOUNTS_TOO_MANY_REQUESTS`
   */
  invite(input: {
    readonly address: string;
    readonly name: string;
    readonly data?: InvitationData;
    readonly sendEmail?: boolean;
    readonly visitor?: AccountVisitor;
  }): Promise<InvitationIssued>;
  /**
   * For the site's own code: withdraws the address's invitation, so its
   * link is refused; `withdrawn` says whether there was one.
   */
  withdrawInvitation(input: {
    readonly address: string;
  }): Promise<{ readonly withdrawn: boolean }>;
  /**
   * Accepts an invitation by its link's token: makes the verified account
   * for the invited address, with the password chosen, held to every rule a
   * new password is, and signs it in. Of two uses at once, exactly one
   * makes the account. With `address`, refused unless it is the invited one.
   *
   * @throws `ACCOUNTS_LINK_REFUSED` (`data.reason`: `invalid`, `expired`,
   *   `spent`, `other-address`, `has-account`), `ACCOUNTS_INVALID_INPUT` for
   *   a refused password
   */
  acceptInvitation(
    input: ForVisitor &
      WithToken & { readonly password: string; readonly address?: string }
  ): Promise<AcceptedInvitation>;

  /**
   * For the site's own code, never a visitor's request: ends every session
   * of the account, as staff's action of the same name does, so its next
   * request is signed out. Links and codes already sent keep working.
   * Recorded in core's audit log.
   *
   * @throws `ACCOUNTS_NOT_FOUND`
   */
  endAccountSessions(input: ForAccount): Promise<AccountOutcome>;
  /**
   * For the site's own code: deactivates the account, as staff's action of
   * the same name does. Every session ends, every link and code is voided,
   * and it signs in nowhere until reactivated. Recorded in core's audit
   * log; other plugins hear of it.
   *
   * @throws `ACCOUNTS_NOT_FOUND`, and `ACCOUNTS_NOT_APPLICABLE` with
   *   `data.reason` `"already-deactivated"`
   */
  deactivateAccount(input: ForAccount): Promise<AccountOutcome>;
  /**
   * For the site's own code: reactivates a deactivated account, as staff's
   * action of the same name does. Its holder signs in again. Recorded in
   * core's audit log; other plugins hear of it.
   *
   * @throws `ACCOUNTS_NOT_FOUND`, and `ACCOUNTS_NOT_APPLICABLE` with
   *   `data.reason` `"already-active"`
   */
  reactivateAccount(input: ForAccount): Promise<AccountOutcome>;
  /**
   * For the site's own code: where the account stands, as a union on
   * `status`: `active` (with whether its address is verified),
   * `deactivated` (with when), or `deleted`, which is also the answer for an
   * id that never named an account, since deleting one keeps nothing of it.
   * Reads only, and records nothing.
   *
   * Core's lookup by id (`principals.byId`) still answers `null` for a
   * deactivated account and a deleted one alike, because its answer acts as
   * the person; this is where a site tells the two apart, so it clears what
   * it holds for an account only once it is deleted.
   *
   * @experimental
   */
  accountStatus(input: ForAccount): Promise<AccountStatus>;

  /**
   * The visitor a request carries: its network key and the plugin's
   * cookies. Takes the request's headers alone where there is no request,
   * as in a server component or a server action.
   */
  visitorFrom(request: Request | Headers): AccountVisitor;
  /**
   * Refuses a request whose `Origin` (or, without one, its `Referer`) is not
   * the site's configured origin.
   *
   * @throws `ACCOUNTS_CROSS_SITE`
   */
  checkOrigin(headers: Headers): void;
  /**
   * Where to send a visitor next: `next` when it is a path on the site's
   * own origin, else `fallback`.
   */
  returnPath(next: string | undefined, fallback?: string): string;
  /** The site's sign-in page, with `returnTo` to come back to when it is a path on the site. */
  signInPath(returnTo?: string): string;
  /** How to write a cookie change: its name, value and attributes. */
  cookieWrite(change: AccountCookieChange): CookieWrite;
  /**
   * The cookie that keeps a link page's token, which the site's Proxy set
   * when the visitor arrived from the link: its name, which the page's
   * action reads the token by when the form sends none, and the write that
   * removes it once the confirmation went through, marked `Secure` as the
   * arrival marked it, by the request's `headers`. Undefined on a site that
   * keeps link tokens in the address, as by default: there is no cookie.
   */
  linkCookie(
    page: LinkPage,
    headers: Headers
  ):
    | {
        readonly name: string;
        readonly clear: CookieWrite;
      }
    | undefined;
}
