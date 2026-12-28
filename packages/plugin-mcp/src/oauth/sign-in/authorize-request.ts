/**
 * Reading what an AI app asks at authorize, with no network and before anyone
 * signs in.
 *
 * What is wrong with a request falls in two groups, told to different people.
 * The client ID, the return address and `state` decide where an answer goes,
 * so while any of them is wrong nothing may be sent anywhere: the person sees
 * a page on this site. Everything else is the app's own mistake (no PKCE, a
 * scope there is none of, another resource), which the app is told at its
 * return address, but only once that address has been checked against the
 * app's own list. Until then the mistake is carried with the request.
 *
 * @module oauth/sign-in/authorize-request
 */
import {
  CLIENT_ID_REFUSALS,
  readClientId,
  type ClientIdRefusal,
} from "../client-id";
import { SIGN_IN_REQUEST_BUDGET } from "../limits";
import {
  readRedirectUri,
  REDIRECT_URI_REFUSALS,
  type RedirectUriRefusal,
} from "../redirect-uri";
import { hasAddressCharacters } from "../url-text";

import type { AccessLevel } from "./ceiling";
import { parameter } from "./parameters";
import { levelAsked, scopeOfLevel } from "./scopes";

/** The errors an app is told at its return address for its own mistakes. */
export const REQUEST_ERRORS = [
  "invalid_request",
  "unsupported_response_type",
  "invalid_scope",
  "invalid_target",
] as const;

/** An app's own mistake, as OAuth names it. */
export type RequestError = (typeof REQUEST_ERRORS)[number];

/** What an app asked for, or the mistake it is to be told. */
export type Asked =
  | {
      readonly ok: true;
      readonly codeChallenge: string;
      readonly level: AccessLevel;
    }
  | { readonly ok: false; readonly error: RequestError };

/** A request whose answer has somewhere to go, once that place is checked. */
export interface AuthorizeRequest {
  readonly clientId: string;
  readonly redirectUri: string;
  /** The app's own value, given back unchanged; null when it sent none. */
  readonly state: string | null;
  readonly asked: Asked;
}

/** An authorize request, read. */
export type AuthorizeReading =
  | { readonly ok: true; readonly request: AuthorizeRequest }
  | {
      readonly ok: false;
      /** Which value was wrong, and how, for the log: never the value. */
      readonly reason:
        | `client-id-${ClientIdRefusal | "repeated"}`
        | `redirect-uri-${RedirectUriRefusal | "repeated"}`
        | "state";
      /** The same, in words for the person. */
      readonly message: string;
    };

/** A PKCE S256 challenge: a SHA-256 in base64url, always 43 characters. */
const S256_CHALLENGE = /^[A-Za-z0-9_-]{43}$/;

/**
 * Read an authorize request's query. `resource` is the one resource sign-in
 * is for, and `siteHosts` the site's own hosts, on which no client ID may be.
 */
export function readAuthorizeRequest(
  params: URLSearchParams,
  site: { readonly resource: string; readonly siteHosts: ReadonlySet<string> }
): AuthorizeReading {
  const clientId = parameter(params, "client_id");
  if (!clientId.sent && clientId.repeated) {
    return {
      ok: false,
      reason: "client-id-repeated",
      message: "The app sent its client ID more than once.",
    };
  }
  const client = readClientId(
    clientId.sent ? clientId.value : "",
    site.siteHosts
  );
  if (client.kind === "refused") {
    return {
      ok: false,
      reason: `client-id-${client.reason}`,
      message: CLIENT_ID_REFUSALS[client.reason],
    };
  }

  const redirectUri = parameter(params, "redirect_uri");
  if (!redirectUri.sent && redirectUri.repeated) {
    return {
      ok: false,
      reason: "redirect-uri-repeated",
      message: "The app sent its return address more than once.",
    };
  }
  const target = readRedirectUri(redirectUri.sent ? redirectUri.value : "");
  if (!target.ok) {
    return {
      ok: false,
      reason: `redirect-uri-${target.reason}`,
      message: REDIRECT_URI_REFUSALS[target.reason],
    };
  }

  const state = parameter(params, "state");
  if (state.sent ? !isCarriedState(state.value) : state.repeated) {
    return {
      ok: false,
      reason: "state",
      message: `The app's state value was sent more than once, is longer than ${SIGN_IN_REQUEST_BUDGET.state} characters, or holds a space, a quote, a backslash or a character outside plain ASCII.`,
    };
  }

  return {
    ok: true,
    request: {
      clientId: client.clientId,
      redirectUri: target.uri,
      state: state.sent ? state.value : null,
      asked: readAsked(params, site.resource),
    },
  };
}

/** Whether `state` can be carried with the request and given back unchanged. */
function isCarriedState(state: string): boolean {
  return (
    state.length <= SIGN_IN_REQUEST_BUDGET.state && hasAddressCharacters(state)
  );
}

/**
 * The request's PKCE challenge, or null without a good one. S256, always: a
 * challenge without its method means `plain`, which proves nothing to anyone
 * who saw the request, so it is no better than none.
 */
function s256Challenge(params: URLSearchParams): string | null {
  const challenge = parameter(params, "code_challenge");
  const method = parameter(params, "code_challenge_method");
  return challenge.sent &&
    S256_CHALLENGE.test(challenge.value) &&
    method.sent &&
    method.value === "S256"
    ? challenge.value
    : null;
}

/** What the rest of the request asks for, or the app's first mistake in it. */
function readAsked(params: URLSearchParams, resource: string): Asked {
  const mistaken = (error: RequestError): Asked => ({ ok: false, error });

  const responseType = parameter(params, "response_type");
  if (!responseType.sent) return mistaken("invalid_request");
  if (responseType.value !== "code") {
    return mistaken("unsupported_response_type");
  }

  const codeChallenge = s256Challenge(params);
  if (codeChallenge === null) return mistaken("invalid_request");

  // The one resource this server issues tokens for, named exactly.
  const target = parameter(params, "resource");
  if (!target.sent || target.value !== resource) {
    return mistaken("invalid_target");
  }

  const scope = parameter(params, "scope");
  if (!scope.sent && scope.repeated) return mistaken("invalid_request");
  const level = levelAsked(scope.sent ? scope.value : undefined);
  if (level === null) return mistaken("invalid_scope");

  return { ok: true, codeChallenge, level };
}

/**
 * The address that begins `request` again, for someone else at this browser:
 * a request belongs to who was signed in when it began. Null for one that
 * carries the app's own mistake, which isn't kept whole. A path of this site,
 * under the endpoint at `doorPath` whose tokens name `resource`.
 */
export function beginAgain(
  { clientId, redirectUri, state, asked }: AuthorizeRequest,
  { doorPath, resource }: { doorPath: string; resource: string }
): string | null {
  if (!asked.ok) return null;
  const query = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirectUri,
    ...(state === null ? {} : { state }),
    code_challenge: asked.codeChallenge,
    code_challenge_method: "S256",
    resource,
    scope: scopeOfLevel(asked.level),
  });
  return `${doorPath}/oauth/authorize?${query.toString()}`;
}
