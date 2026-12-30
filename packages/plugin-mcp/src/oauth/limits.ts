/**
 * The sizes everything an AI app sends at sign-in is held to.
 *
 * One reason sets them: a sign-in request is carried between the app's
 * authorize call, the consent page and the grant step in core's one-time
 * secrets (`ctx.security.secrets.mintToken`), whose `data` is stored in clear
 * and refused above 1 KB of JSON. So the client ID and the redirect address
 * this plugin accepts, together with what an authorize request adds beside
 * them, must fit in that 1 KB, whatever the app sends: at their longest, with
 * a `state` of 255 characters, they come to 1,021 bytes of the 1,024
 * (`limits.test.ts`). A longer `state` is carried where the others leave room
 * for it (`sign-in/kept-request.ts`). A cap chosen for each
 * value on its own adds up to more than the whole, and the request would then
 * be refused at the mint, after the person had signed in, instead of at the
 * first check.
 *
 * {@link SIGN_IN_REQUEST_BUDGET} is that sum, kept in one place. The client
 * ID and redirect validators read their caps from it, so a cap cannot grow
 * without the sum growing with it, and `__tests__/limits.test.ts` holds the
 * sum within the secret's limit.
 *
 * @module oauth/limits
 */

/**
 * The most a one-time secret's `data` may hold, in bytes of JSON: core's
 * documented limit for `ctx.security.secrets`.
 */
export const SECRET_DATA_MAX_BYTES = 1024;

/**
 * The longest value each part of a sign-in request may have, in characters.
 * Every value here must be printable ASCII by the time it is carried, so a
 * character is a byte. The client ID and return address validators refuse a
 * quote and a backslash too, so neither needs escaping in JSON. Of the scopes
 * only the level they ask for is carried, which is shorter.
 *
 * - `clientId`: an app's client ID, a document address or an ID added by hand.
 * - `redirectUri`: the address the app asked to return to.
 * - `state`: the app's own value, given back to it unchanged. The one length
 *   here that isn't a limit: it is what fits beside the longest of the others.
 * - `codeChallenge`: a PKCE S256 challenge, which is always 43 characters.
 * - `scope`: the scopes the app asked for, as one space-separated string.
 * - `userId`: the person who started the request, as core names them.
 */
export const SIGN_IN_REQUEST_BUDGET: {
  readonly clientId: 255;
  readonly redirectUri: 255;
  readonly state: 255;
  readonly codeChallenge: 43;
  readonly scope: 64;
  readonly userId: 64;
} = {
  clientId: 255,
  redirectUri: 255,
  state: 255,
  codeChallenge: 43,
  scope: 64,
  userId: 64,
};

/** The longest client ID accepted, in characters. */
export const MAX_CLIENT_ID_LENGTH: typeof SIGN_IN_REQUEST_BUDGET.clientId =
  SIGN_IN_REQUEST_BUDGET.clientId;

/** The longest redirect address accepted, in characters. */
export const MAX_REDIRECT_URI_LENGTH: typeof SIGN_IN_REQUEST_BUDGET.redirectUri =
  SIGN_IN_REQUEST_BUDGET.redirectUri;

/** The most redirect addresses one app may list. */
export const MAX_REDIRECT_URIS = 10;

/** The longest name an app's metadata document may give, in characters. */
export const MAX_DOCUMENT_NAME_LENGTH = 100;

/** The longest name a person may give an app they add by hand, in characters. */
export const MAX_BY_HAND_NAME_LENGTH = 80;
