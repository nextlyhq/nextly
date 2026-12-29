/**
 * A host's registrable domain: the part of its name its owner registered
 * (`example.co.uk` in `login.example.co.uk`), read from the Public Suffix
 * List, including the section of suffixes under which anyone can register a
 * site of their own (`github.io`, `vercel.app`), so two sites there are two
 * domains.
 *
 * One reading for every place it is asked: the client ID rules and the
 * return address rules refuse a host it can't read, and consent shows only
 * the domains it gave, so nothing consent shows as a domain was guessed.
 *
 * @module oauth/registrable-domain
 */
import { parse } from "tldts";

/**
 * The registrable domain of `hostname`, as the URL standard writes it.
 *
 * - An IP address, and a name that is itself a public suffix (`localhost`,
 *   `co.uk`, `github.io`), have none of their own and stand for themselves.
 * - Null when it can't be worked out: a host with an empty part, a part that
 *   starts or ends with a hyphen, or a character a domain name can't hold.
 *   The URL standard lets such a host through unchanged, and read as a whole
 *   it could lead with any name it likes.
 */
export function registrableDomainOf(hostname: string): string | null {
  const read = parse(hostname, { allowPrivateDomains: true });
  if (read.isIp === true) return hostname;
  if (read.domain !== null) return read.domain;
  return read.publicSuffix === hostname ? hostname : null;
}
