/**
 * Who calls the command door: the credential its bearer token is for.
 *
 * The door takes `Authorization: Bearer <token>` and nothing else. It never
 * reads a session cookie, so a browser that holds a signed-in session reaches
 * nothing here by carrying it. The token is one of two kinds, told apart by
 * its shape:
 *
 * - a signed token (three dot-separated parts) must be one the command door
 *   takes, a CLI sign-in's or an agent pass's, signed by this site, whose
 *   credential still stands; a chat-app pass, made for another door, is
 *   refused before its row is read, and so is any other signed token;
 * - anything else is an API key, judged as the REST API judges one
 *   (`requireApiKeyAuth`): its own grants, its own rate limit, and refused
 *   when unknown, revoked, expired or its maker is inactive.
 *
 * @module api/command-door/authenticate
 * @experimental
 */
import type {
  CliCredentialRefusal,
  CliCredentialService,
  VerifiedCliCredential,
} from "../../auth/cli-credentials/service";
import type { requireApiKeyAuth } from "../../auth/middleware";
import { refusalError } from "../../auth/middleware/error-response";
import type { NextlyError } from "../../errors/nextly-error";
import { presentedApiKey } from "../../middleware/rest-callers";

/**
 * An API key the door accepted, as API key authentication resolved it: the
 * key's own id, its maker, and its own grants and roles.
 *
 * @experimental
 */
export type CommandDoorApiKey = Exclude<
  Awaited<ReturnType<typeof requireApiKeyAuth>>,
  null | { statusCode: number }
>;

/**
 * A caller the door accepted: a CLI credential (a person's sign-in, or an
 * agent pass made from one), or an API key.
 *
 * @experimental
 */
export type CommandDoorCaller =
  | { kind: "cli"; credential: VerifiedCliCredential }
  | { kind: "api-key"; key: CommandDoorApiKey };

/**
 * What authenticating a call came to: the caller, or why there is none,
 * `no-bearer` when the call presented no bearer token at all. A refused API
 * key carries API key authentication's own answer, as the REST API gives
 * it: 401 for a key that is not valid, 429 for one past its own rate limit
 * (with its wait), and 503 when keys could not be checked.
 *
 * @experimental
 */
export type CommandDoorAuthentication =
  | { ok: true; caller: CommandDoorCaller }
  | { ok: false; reason: "no-bearer" | CliCredentialRefusal }
  | { ok: false; reason: "api-key-refused"; refusal: NextlyError };

/** What the door authenticates through. */
export interface CommandDoorAuthenticators {
  credentials: Pick<CliCredentialService, "verify">;
  /** API key authentication, as the REST API runs it on a request. */
  apiKeys: (request: Request) => ReturnType<typeof requireApiKeyAuth>;
}

/**
 * Whether `token` has a signed token's shape: three dot-separated parts. An
 * API key has no dot in it, so the two can't be taken for each other.
 */
function isSignedToken(token: string): boolean {
  return token.split(".").length === 3;
}

/**
 * Authenticate a call at the command door by its bearer token alone. The
 * header is read as every bearer credential on this site is read
 * (`presentedApiKey`), so the door and the API agree on what a request
 * presents. The token itself never leaves this function.
 *
 * @experimental
 */
export async function authenticateAtCommandDoor(
  request: Request,
  { credentials, apiKeys }: CommandDoorAuthenticators
): Promise<CommandDoorAuthentication> {
  const token = presentedApiKey(request);
  if (token === null) return { ok: false, reason: "no-bearer" };
  if (isSignedToken(token)) {
    const verified = await credentials.verify(token, "command");
    return verified.ok
      ? { ok: true, caller: { kind: "cli", credential: verified.credential } }
      : { ok: false, reason: verified.reason };
  }
  const key = await apiKeys(request);
  // A bearer is present, so the key is always judged: null would mean the
  // header vanished between the two reads, and is refused as no key.
  if (key === null) return { ok: false, reason: "invalid" };
  if ("statusCode" in key) {
    return { ok: false, reason: "api-key-refused", refusal: refusalError(key) };
  }
  return { ok: true, caller: { kind: "api-key", key } };
}
