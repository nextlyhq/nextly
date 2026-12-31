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

import type { SharedNamePublicData } from "../../../errors/public-data";
import { CliError } from "../cli-error";
import { defineCodes } from "../define";
import { sharedNameWhy } from "../shared-name";

export const SITE_CODES = defineCodes({
  SITE_NAME_TAKEN: {
    cause:
      "`nextly sites add` was given a name this project already saves a site under, so nothing was saved.",
  },
  SITE_PRODUCTION_TAKEN: {
    cause:
      "`nextly sites add --env production` was given while this project already saves a production site, so nothing was saved.",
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
  SITE_NOT_SIGNED_IN: {
    cause:
      "A command was run on a saved site this command line is not signed in to, or whose sign-in has ended, so nothing was sent to it.",
  },
  SITE_SIGN_IN_ELSEWHERE: {
    cause:
      "The sign-in kept for a saved site's issuer was made at another address than the one the saved site names, so the command line sent it nowhere.",
  },
  SITE_OPERATION_NOT_OFFERED: {
    cause:
      "The saved site's command door does not offer the operation the command runs, as its discovery document says, so nothing was sent to it.",
  },
  SITE_CALL_FAILED: {
    cause:
      "A saved site answered a call from the command line with an error this command line has no code of its own for, or could not be reached partway through a run.",
  },
  // A person's own change on a live site, asked about at their terminal before it is sent.
  SITE_RUN_DECLINED: {
    cause:
      "A change on a live site was not confirmed at the terminal: its question was answered no or left unanswered, or the site's name was typed wrong, so nothing was sent to run.",
  },
  // A person's own change on a live site that nobody can be asked about here, given no `--yes`.
  SITE_RUN_CONFIRMATION_REQUIRED: {
    cause:
      "A change on a live site, run on your own sign-in, asks before it is sent, and no terminal could ask it (output that isn't a terminal, CI, or --non-interactive) and --yes was not given, so nothing was sent to run.",
  },
  // `--yes` meeting a question it never answers (`cli/render/yes-answers.ts`).
  YES_NOT_ACCEPTED: {
    cause:
      "--yes was given for a question it never answers: consent to remove content or media on a live site, or a live site's question about an agent's run, so nothing was sent to run.",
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

/** `nextly sites add <name> --env production` where the project saves `first` as production already. */
export function siteProductionTaken(
  name: string,
  first: string,
  url: string
): CliError {
  return new CliError("SITE_PRODUCTION_TAKEN", {
    what: `This project already saves "${first}" (${url}) as its production site. "${name}" was not saved.`,
    why: `A project has one production, and ${SITES_FILE} is the one place that sees every site it saves.`,
    next: `Save "${name}" as staging or local, or run \`nextly sites remove ${first}\` first if "${name}" replaces it.`,
    context: { name, first },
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
    what: `Could not reach ${origin}. Nothing was sent to it, and nothing was saved.`,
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
    what: `${origin} answered ${status} for its discovery document, with nothing the command line can read. Nothing else was sent to it, and nothing was saved.`,
    why: "A Nextly site whose AI access is on answers with a JSON document naming its version, protocol versions, sign-in, operations and limits. Something else answered: a proxy, another app, or a Nextly version too old to have a command door.",
    next: "Check the address is the site's own, and that the site runs a Nextly version with a command door.",
    context: { status },
  });
}

/**
 * The saved site `name` (at `url`) has no sign-in on this machine, or the one
 * it had has ended: `ended` says which.
 */
export function siteNotSignedIn(
  name: string,
  url: string,
  ended: boolean
): CliError {
  return new CliError("SITE_NOT_SIGNED_IN", {
    what: ended
      ? `Your sign-in to ${siteHost(url)} has ended. Nothing was sent to it.`
      : `This command line is not signed in to ${siteHost(url)}. Nothing was sent to it.`,
    why: "A command runs on a live site as the person signed in to it from this machine, and nobody is.",
    next: `Run \`nextly login ${name}\`, then run the command again.`,
    context: { site: name },
  });
}

/**
 * The saved site at `url` does not offer `command`, which this command line,
 * Nextly `version`, runs through a site's command door.
 */
export function siteOperationNotOffered(
  command: readonly string[],
  url: string,
  version: string
): CliError {
  const line = `nextly ${command.join(" ")}`;
  return new CliError("SITE_OPERATION_NOT_OFFERED", {
    what: `\`${line}\` needs Nextly ${version} or later on ${siteHost(url)}. Nothing was sent to it.`,
    why: "The site's discovery document lists the operations its command door offers, and this one is not among them: the site runs an earlier Nextly, or a plugin that adds it is not installed there.",
    next: `Upgrade Nextly on ${siteHost(url)}, or install the plugin there, then run the command again.`,
    context: { command: line, version },
  });
}

/**
 * The site at `url` answered a call with `status` and an error the command
 * line has no code of its own for (`code`, and the site's own `message` and
 * `data`, made safe to print), or could not be reached partway through
 * (`status` null).
 */
export function siteCallFailed(
  url: string,
  status: number | null,
  answered: {
    code: string | null;
    message: string | null;
    /** Whether the site says the run ended as refused, with nothing changed. */
    runRefused?: boolean;
    data?: SharedNamePublicData;
  }
): CliError {
  const host = siteHost(url);
  return new CliError("SITE_CALL_FAILED", {
    what:
      status === null
        ? `${host} could not be reached partway through the run.`
        : `${host} answered ${status}${answered.code === null ? "" : ` (${answered.code})`}${answered.message === null ? "." : `: ${answered.message}`}`,
    why:
      status === null
        ? "The site stopped answering after the run had started, so whether it did anything is not known."
        : (sharedNameWhy(answered.data) ??
          "The site refused the call or failed on it, with an error this command line has no code of its own for."),
    next:
      status === null
        ? "Check the site's Activity log for the run before running it again."
        : "Do what the site's message says, then run the command again.",
    data: answered.data,
    context: {
      status,
      code: answered.code,
      ...(answered.runRefused === true ? { runRefused: true } : {}),
    },
  });
}

/**
 * The saved site `name` names `url`, and the sign-in kept for its issuer was
 * made at `signedInAt`, another origin: its token goes to neither.
 */
export function siteSignInElsewhere(
  name: string,
  url: string,
  signedInAt: string
): CliError {
  return new CliError("SITE_SIGN_IN_ELSEWHERE", {
    what: `The saved site "${name}" is at ${url}, and the sign-in kept for it was made at ${signedInAt}. Nothing was sent to either.`,
    why: "A sign-in is sent only to the address it was made at. The saved site's address and its issuer name different places: the saved-sites file may have been edited to send your sign-in elsewhere.",
    next: `Check ${SITES_FILE}. If ${url} is the site you mean, sign in to it with \`nextly login ${url}\`.`,
    context: { site: name },
  });
}

/**
 * A person's own run of `command` on the saved site `name` (at `url`) was not confirmed at their
 * terminal: `typedName` says whether the question asked for the site's name to be typed, which
 * a run that removes content or media asks for, or for a yes. Nothing was sent to run.
 */
export function siteRunDeclined(
  command: readonly string[],
  name: string,
  url: string,
  typedName: boolean
): CliError {
  return new CliError("SITE_RUN_DECLINED", {
    what: `\`nextly ${command.join(" ")}\` was not run on ${siteHost(url)}: ${typedName ? `the name typed is not "${name}"` : "the question was not answered yes"}. Nothing was sent to run.`,
    why: typedName
      ? "A run that removes content or media on a live site goes ahead from a person's terminal only once they type the site's saved name exactly. Anything else, Enter and the end of input included, is no."
      : "A change on a live site goes ahead from a person's terminal only once they answer y. Enter and the end of input are no.",
    next: typedName
      ? `Run the command again and type ${name} when asked.`
      : "Run the command again and answer y, or give --yes to answer it without being asked.",
    context: { site: name, typedName },
  });
}

/**
 * A person's own change, `command`, on the saved site `name` at `url` could not be asked about:
 * nobody can answer at this terminal (`canPrompt`), and `--yes` was not given. A run on the
 * person's own sign-in is never sent unasked; `typedName` where its question is the site's name,
 * which `--yes` never answers. Nothing was sent to run.
 */
export function siteRunConfirmationRequired(
  command: readonly string[],
  name: string,
  url: string,
  typedName: boolean
): CliError {
  return new CliError("SITE_RUN_CONFIRMATION_REQUIRED", {
    what: `\`nextly ${command.join(" ")}\` was not run on ${siteHost(url)}: it asks before it is sent, and nobody could be asked here. Nothing was sent to run.`,
    why: "A change on a live site, run on your own sign-in, goes ahead only once you confirm it. No terminal is attached to ask (or `--non-interactive` was given, or `CI` is set), and `--yes` was not given.",
    next: typedName
      ? `Run it again from your own terminal and type ${name} when asked: --yes never answers a run that removes content or media.`
      : `Run it again from your own terminal and answer y, or give --yes to answer it without being asked.`,
    context: { site: name, typedName },
  });
}

/**
 * `--yes` was given to a run of `command` on the saved site at `url` whose question it never
 * answers; `needs` is what must happen instead, as `yesAnswer` says it. Nothing was sent to run.
 */
export function yesNotAccepted(
  command: readonly string[],
  url: string,
  needs: string
): CliError {
  return new CliError("YES_NOT_ACCEPTED", {
    what: `\`nextly ${command.join(" ")}\` was not run on ${siteHost(url)}: this run needs ${needs}. Nothing was sent to run.`,
    why: "--yes answers routine questions only: never consent to remove content or media on a live site, and never a live site's question about a run an agent makes.",
    next: "Run it again without --yes: a person answers its question at their own terminal, and the site's own rules decide an agent's run.",
  });
}
