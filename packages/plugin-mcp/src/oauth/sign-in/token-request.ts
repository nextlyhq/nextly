/**
 * Reading an app's token request: a form, held to a size before any of it is
 * parsed, with every parameter its grant needs.
 *
 * A request that is merely incomplete is refused here, before core sees it:
 * core would take a missing return address or verifier for a wrong one, and
 * end a connection over an app's slip.
 *
 * Clients here are public: they have no secret, and one that sends one, or
 * any other proof of itself, is refused rather than taken as checked. Sent
 * without a value, such a parameter counts as not sent, as every other does.
 *
 * @module oauth/sign-in/token-request
 */
import type { TokenError } from "./answers";
import { parameter } from "./parameters";
import { levelAsked } from "./scopes";

/** The most of a token request read, in bytes: several times the longest real one. */
export const MAX_TOKEN_REQUEST_BYTES: number = 8 * 1024;

/** The parameters a client proves itself with by a signed assertion. */
const ASSERTION_PARAMETERS = [
  "client_assertion",
  "client_assertion_type",
] as const;

/** The type of an assertion that is a signed JWT (RFC 7523 §2.2). */
const JWT_BEARER = "urn:ietf:params:oauth:client-assertion-type:jwt-bearer";

/** A token request, whole. */
export interface TokenRequest {
  readonly clientId: string;
  /** The code or the refresh token. */
  readonly credential: string;
  /** What proves a code's holder began the sign-in; null for a renewal. */
  readonly proof: {
    readonly codeVerifier: string;
    readonly redirectUri: string;
  } | null;
  /** Whether it names a resource, and not the one this site is. */
  readonly namesAnotherResource: boolean;
}

/** How a client tried to prove itself, without the proof. */
export interface RefusedAssertion {
  /** The client ID it came with; null without one. */
  readonly clientId: string | null;
  /** `jwt-bearer`, the one type there is a standard for, or `other`. */
  readonly method: "jwt-bearer" | "other";
}

/** A token request, read. */
export type TokenRequestReading =
  | { readonly ok: true; readonly asked: TokenRequest }
  | {
      readonly ok: false;
      readonly error: TokenError;
      /** The assertion that was refused, where one was sent. */
      readonly asserted?: RefusedAssertion;
    };

const refused = (error: TokenError): TokenRequestReading => ({
  ok: false,
  error,
});

/** Read a token request for the one `resource` this site issues for. */
export async function readTokenRequest(
  request: Request,
  resource: string
): Promise<TokenRequestReading> {
  const form = await formOf(request);
  if (form === null) return refused("invalid_request");
  const isThere = (name: string): boolean => {
    const given = parameter(form, name);
    return given.sent || given.repeated;
  };
  const clientId = parameter(form, "client_id");
  if (ASSERTION_PARAMETERS.some(isThere)) {
    return {
      ok: false,
      error: "invalid_client",
      asserted: {
        clientId: clientId.sent ? clientId.value : null,
        method:
          form.get("client_assertion_type") === JWT_BEARER
            ? "jwt-bearer"
            : "other",
      },
    };
  }
  if (request.headers.has("authorization") || isThere("client_secret")) {
    return refused("invalid_client");
  }

  const grantType = parameter(form, "grant_type");
  if (!grantType.sent || !clientId.sent) return refused("invalid_request");
  const target = parameter(form, "resource");
  const common = {
    clientId: clientId.value,
    namesAnotherResource: target.sent
      ? target.value !== resource
      : target.repeated,
  };
  switch (grantType.value) {
    case "authorization_code":
      return readCode(form, common);
    case "refresh_token":
      return readRefreshToken(form, common);
    default:
      return refused("unsupported_grant_type");
  }
}

/** What both grants' requests hold. */
type Common = Pick<TokenRequest, "clientId" | "namesAnotherResource">;

/** Read the rest of a request that exchanges a code. */
function readCode(form: URLSearchParams, common: Common): TokenRequestReading {
  const code = parameter(form, "code");
  const codeVerifier = parameter(form, "code_verifier");
  const redirectUri = parameter(form, "redirect_uri");
  if (!code.sent || !codeVerifier.sent || !redirectUri.sent) {
    return refused("invalid_request");
  }
  return {
    ok: true,
    asked: {
      ...common,
      credential: code.value,
      proof: {
        codeVerifier: codeVerifier.value,
        redirectUri: redirectUri.value,
      },
    },
  };
}

/**
 * Read the rest of a request that renews. A scope this site has none of is
 * refused; one wider than was allowed is answered with what was.
 */
function readRefreshToken(
  form: URLSearchParams,
  common: Common
): TokenRequestReading {
  const refreshToken = parameter(form, "refresh_token");
  const scope = parameter(form, "scope");
  if (!refreshToken.sent || (!scope.sent && scope.repeated)) {
    return refused("invalid_request");
  }
  if (levelAsked(scope.sent ? scope.value : undefined) === null) {
    return refused("invalid_scope");
  }
  return {
    ok: true,
    asked: { ...common, credential: refreshToken.value, proof: null },
  };
}

/**
 * The request's form, or null for one that isn't a form, or is longer than
 * any token request is. One that says it is too long isn't read at all, and
 * one that doesn't say is read no further than the limit.
 */
async function formOf(request: Request): Promise<URLSearchParams | null> {
  const type = (request.headers.get("content-type") ?? "")
    .split(";", 1)[0]
    ?.trim()
    .toLowerCase();
  if (type !== "application/x-www-form-urlencoded") return null;
  if (
    Number(request.headers.get("content-length") ?? 0) > MAX_TOKEN_REQUEST_BYTES
  ) {
    return null;
  }
  if (request.body === null) return new URLSearchParams();

  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = request.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_TOKEN_REQUEST_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
}
