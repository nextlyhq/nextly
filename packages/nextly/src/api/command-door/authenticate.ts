/**
 * Who calls the command door: the credential its bearer token is for.
 *
 * The door takes `Authorization: Bearer <token>` and nothing else. It never
 * reads a session cookie, so a browser that holds a signed-in session reaches
 * nothing here by carrying it. The token must be one the command door takes,
 * a CLI sign-in's or an agent pass's, signed by this site, whose credential
 * still stands; a chat-app pass, made for another door, is refused before its
 * row is read.
 *
 * @module api/command-door/authenticate
 * @experimental
 */
import type {
  CliCredentialRefusal,
  CliCredentialService,
  VerifiedCliCredential,
} from "../../auth/cli-credentials/service";
import { presentedApiKey } from "../../middleware/rest-callers";

/**
 * What authenticating a call came to: the credential, or why there is none,
 * `no-bearer` when the call presented no bearer token at all.
 *
 * @experimental
 */
export type CommandDoorAuthentication =
  | { ok: true; credential: VerifiedCliCredential }
  | { ok: false; reason: "no-bearer" | CliCredentialRefusal };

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
  credentials: Pick<CliCredentialService, "verify">
): Promise<CommandDoorAuthentication> {
  const token = presentedApiKey(request);
  if (token === null) return { ok: false, reason: "no-bearer" };
  const verified = await credentials.verify(token, "command");
  return verified.ok
    ? { ok: true, credential: verified.credential }
    : { ok: false, reason: verified.reason };
}
