/**
 * The command door's protocol version: which shape of call and answer a
 * command line and a site speak to each other in.
 *
 * Every request the command line makes to the door names the version it
 * speaks in one header. A site serves its current version and the one
 * before it, so a command line one version behind or ahead of the site
 * still works while either is upgraded; a call naming any other version is
 * refused before anything is read, naming the versions the site serves and
 * which side to upgrade. The discovery document answers whatever version a
 * call names, since it is where a command line learns what the site serves.
 *
 * The site and the command line read the same constants from here, so the
 * two can't disagree about what the current version is.
 *
 * @module api/command-door/discovery/protocol
 * @experimental
 */
import { NextlyError } from "../../../errors/nextly-error";

/**
 * The header every request to the command door names its protocol version
 * in, as a whole number.
 *
 * @experimental
 */
export const PROTOCOL_VERSION_HEADER = "Nextly-Protocol-Version";

/**
 * The protocol version this release speaks. Raised by one whenever the shape
 * of a call or an answer changes in a way an older command line or site
 * would misread.
 *
 * @experimental
 */
export const CURRENT_PROTOCOL_VERSION = 1;

/**
 * The versions a site serves when its current one is `current`: that one,
 * and the one before it where there is one. Newest first.
 *
 * @experimental
 */
export function servedProtocolVersions(
  current: number = CURRENT_PROTOCOL_VERSION
): number[] {
  return current > 1 ? [current, current - 1] : [current];
}

/** A version as a header names it: a whole number, else null. */
function versionNamed(header: string | null): number | null {
  if (header === null || !/^\d{1,6}$/.test(header.trim())) return null;
  return Number(header.trim());
}

/**
 * The refusal of a call whose `Nextly-Protocol-Version` (`header`) names no
 * version `served` holds, or null when it names one. A call naming none, or
 * one that is not a whole number, is refused the same way, naming the
 * versions served.
 *
 * @experimental
 */
export function protocolVersionRefusal(
  header: string | null,
  served: readonly number[] = servedProtocolVersions()
): NextlyError | null {
  const asked = versionNamed(header);
  if (asked !== null && served.includes(asked)) return null;
  return NextlyError.protocolVersionUnsupported({ asked, served });
}
