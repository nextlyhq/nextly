/**
 * Reading a site's discovery document from the command line: what the site
 * runs, which command protocol versions it serves, how to sign in to it, and
 * the operations its command door offers.
 *
 * The call names the command line's protocol version, as every call to the
 * door does, and goes through the command line's one way to call a site
 * (`callSite`): no redirect followed, a time limit, and nothing from the
 * site printed but its own public message. The answer is parsed with the
 * schema the site builds it with, then checked for a protocol version both
 * sides speak, with the check the site makes of every call, so the command
 * line refuses before sending anything a site would refuse.
 *
 * @module cli/door-client/discovery
 * @experimental
 */
import {
  DiscoveryDocumentSchema,
  type DiscoveryDocument,
} from "../../api/command-door/discovery/document";
import {
  CURRENT_PROTOCOL_VERSION,
  PROTOCOL_VERSION_HEADER,
  protocolVersionRefusal,
} from "../../api/command-door/discovery/protocol";
import { callSite, type SiteFetch } from "../commands/login-site";
import {
  aiAccessOff,
  siteDiscoveryUnreadable,
  siteUnreachable,
} from "../errors/areas/sites";
import { signInOrigin } from "../open-address";

/** The discovery document's path under the site's API path. */
const DISCOVERY_PATH = "/command/discovery";

/**
 * The headers every call the command line makes to a site's command door
 * carries: the protocol version it speaks.
 *
 * @experimental
 */
export function doorHeaders(): Record<string, string> {
  return { [PROTOCOL_VERSION_HEADER]: String(CURRENT_PROTOCOL_VERSION) };
}

/**
 * `fetch` as a real run meets it.
 *
 * @experimental
 */
export const realFetch: SiteFetch = (url, init) => fetch(url, init);

/**
 * The discovery document of the site at `origin` (an https origin, or http
 * on this machine), or the error that says why there is none: the site
 * could not be reached, its AI access is Off (its door answers 404), it
 * answered with something else, or it serves no protocol version this
 * command line speaks.
 *
 * @experimental
 */
export async function readDiscovery(
  origin: string,
  fetcher: SiteFetch = realFetch
): Promise<DiscoveryDocument> {
  const answer = await callSite(fetcher, origin, DISCOVERY_PATH, {
    method: "GET",
    headers: doorHeaders(),
  });
  if (answer === null) throw siteUnreachable(origin);
  if (answer.status === 404) throw aiAccessOff(origin);
  const parsed =
    answer.status === 200
      ? DiscoveryDocumentSchema.safeParse(answer.body)
      : undefined;
  // The issuer is where the command line signs in, and keys the sign-in by:
  // only an address it would sign in to is taken.
  if (!parsed?.success || signInOrigin(parsed.data.signIn.issuer) === null) {
    throw siteDiscoveryUnreadable(origin, answer.status);
  }
  const unserved = protocolVersionRefusal(
    String(CURRENT_PROTOCOL_VERSION),
    parsed.data.protocol.served
  );
  if (unserved) throw unserved;
  return parsed.data;
}
