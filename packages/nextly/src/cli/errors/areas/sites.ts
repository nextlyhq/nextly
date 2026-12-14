/**
 * Codes for the sites a project saves (`nextly sites add | list | remove`)
 * and for reaching a site's command door from the command line
 * (experimental).
 *
 * Each is raised through the builders below, which the error cases call
 * too, so a code's docs example is what the terminal prints. None is ever
 * handed a token: the saved-sites file holds none, and a site's discovery
 * document holds none either.
 *
 * @module cli/errors/areas/sites
 * @experimental
 */

import { CliError } from "../cli-error";
import { defineCodes } from "../define";

export const SITE_CODES = defineCodes({
  SITE_NAME_TAKEN: {
    cause:
      "`nextly sites add` was given a name this project already saves a site under, so nothing was saved.",
  },
  SITE_NOT_SAVED: {
    cause:
      "The site name given is not one this project saves a site under, so nothing was changed.",
  },
  SITES_FILE_DAMAGED: {
    cause:
      "The project's saved-sites file, `nextly.sites.json`, is not one the command line can read: it was edited by hand, or a merge left it broken.",
  },
  SITE_UNREACHABLE: {
    cause:
      "The command line could not reach the site for its discovery document, so nothing was sent to it and nothing was saved.",
  },
  AI_ACCESS_OFF: {
    cause:
      "The site's command door and its discovery document answered as not there: the site's AI access is Off, or the address is not a Nextly site.",
  },
  SITE_DISCOVERY_UNREADABLE: {
    cause:
      "The site answered for its discovery document with something that is not one, so nothing was saved.",
  },
  PROTOCOL_VERSION_UNSUPPORTED: {
    cause:
      "The command line and the site share no command protocol version, so nothing was sent; the command line or the site must be upgraded.",
    from: [
      {
        code: "PROTOCOL_VERSION_UNSUPPORTED",
        describe: error => ({
          what: error.publicMessage,
          why: "A site serves its current command protocol version and the one before it, so a command line more than one version behind or ahead of it can't reach it until one of the two is upgraded.",
          next: "Upgrade whichever side the message names: the command line with `npm install nextly@latest`, or Nextly on the site.",
        }),
      },
    ],
  },
});

/** The project's saved-sites file, by its name. */
export const SITES_FILE = "nextly.sites.json";

/** A site's address as a message names it: its host, port included. */
function siteHost(origin: string): string {
  return new URL(origin).host;
}

/** `nextly sites add <name>` named a site this project already saves. */
export function siteNameTaken(name: string, url: string): CliError {
  return new CliError("SITE_NAME_TAKEN", {
    what: `This project already saves a site as "${name}" (${url}). Nothing was saved.`,
    why: `A saved site's name is how every command names it, so one name holds one site in ${SITES_FILE}.`,
    next: `Choose another name, or run \`nextly sites remove ${name}\` first.`,
    context: { name },
  });
}

/** A command named a saved site this project does not save. */
export function siteNotSaved(name: string, saved: readonly string[]): CliError {
  return new CliError("SITE_NOT_SAVED", {
    what: `This project saves no site as "${name}". Nothing was changed.`,
    why:
      saved.length > 0
        ? `The sites saved in ${SITES_FILE} are: ${saved.join(", ")}.`
        : `${SITES_FILE} saves no site yet.`,
    next: "Run `nextly sites list` to see them, or `nextly sites add <name> <url>` to save one.",
    context: { name },
  });
}

/** The saved-sites file at `path` is not one the command line can read. */
export function sitesFileDamaged(path: string): CliError {
  return new CliError("SITES_FILE_DAMAGED", {
    what: `${path} is not a saved-sites file the command line can read. Nothing was changed.`,
    why: 'It must be JSON of the shape { "sites": { "<name>": { "url": "https://…", "issuer": "https://…" } } }, as `nextly sites add` writes it.',
    next: `Fix the file, or remove it and save each site again with \`nextly sites add <name> <url>\`.`,
    context: { path },
  });
}

/** The site at `origin` could not be reached for its discovery document. */
export function siteUnreachable(origin: string): CliError {
  return new CliError("SITE_UNREACHABLE", {
    what: `Could not reach ${origin}. Nothing was saved.`,
    why: "The site did not answer: it may be down, or the address may be wrong.",
    next: "Check the address opens in a browser on this machine, then run the command again.",
  });
}

/**
 * The site at `origin` answered as having no command door: its AI access is
 * Off, or the address is not a Nextly site, which answers the same way.
 */
export function aiAccessOff(origin: string): CliError {
  return new CliError("AI_ACCESS_OFF", {
    what: `AI access is off on ${siteHost(origin)}: an owner turns it on in Settings › AI › Access.`,
    why: "The site answered that it has no command door, which is how a Nextly site answers while its AI access is Off. An address that is not a Nextly site answers the same way.",
    next: "Ask an owner of the site to turn AI access on, or check the address, then run the command again.",
  });
}

/** The site at `origin` answered with something that is not a discovery document. */
export function siteDiscoveryUnreadable(
  origin: string,
  status: number
): CliError {
  return new CliError("SITE_DISCOVERY_UNREADABLE", {
    what: `${origin} answered ${status} for its discovery document, with nothing the command line can read. Nothing was saved.`,
    why: "A Nextly site whose AI access is on answers with a JSON document naming its version, protocol versions, sign-in, operations and limits. Something else answered: a proxy, another app, or a Nextly version too old to have a command door.",
    next: "Check the address is the site's own, and that the site runs a Nextly version with a command door.",
    context: { status },
  });
}
