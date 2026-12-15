/**
 * Codes for signing the command line in to a live site and out of it
 * (`nextly login`, `nextly logout`; experimental).
 *
 * Each is raised by the commands through the builders below, which the
 * error cases call too, so a code's docs example is what the terminal
 * prints. No builder is ever handed a token: what a refusal names is the
 * site, and the site's own public message where it gave one.
 *
 * @module cli/errors/areas/sign-in
 */

import { CliError } from "../cli-error";
import { defineCodes } from "../define";

export const SIGN_IN_CODES = defineCodes({
  SIGN_IN_SITE_NOT_HTTPS: {
    cause:
      "The site given to `nextly login` or `nextly logout` is not an https address, or an http address on this machine, the only kinds the command line signs in to.",
  },
  SIGN_IN_SITE_UNREACHABLE: {
    cause:
      "`nextly login` could not reach the site, so the command line was not signed in.",
  },
  SIGN_IN_SITE_REDIRECTED: {
    cause:
      "The site answered one of the command line's sign-in calls with a redirect, which the command line never follows, since every one of those calls carries a sign-in's secret.",
  },
  SIGN_IN_NOT_STARTED: {
    cause:
      "The site would not start a sign-in for the command line, or answered in a way it could not read.",
  },
  SIGN_IN_PAGE_NOT_ON_SITE: {
    cause:
      "The site sent a sign-in page or link that is not on the site's own address, so the command line opened and showed nothing.",
  },
  SIGN_IN_DENIED: {
    cause: "The person denied the sign-in on the site's sign-in page.",
  },
  SIGN_IN_TIMED_OUT: {
    cause:
      "Nobody approved the sign-in in the ten minutes the command line waits.",
  },
  PHONE_SIGN_IN_OFF: {
    cause:
      "The site's configuration turns phone sign-in off (`agents.phoneSignIn` is `false`).",
  },
  SIGN_IN_ACCOUNT_REFUSED: {
    cause:
      "The account that approved the sign-in can no longer sign in to the site: it was deactivated or its sessions were ended.",
  },
  SIGN_IN_NOT_FINISHED: {
    cause:
      "The site refused to finish an approved sign-in, or handed back something the command line could not keep.",
  },
  SIGN_IN_FILE_DAMAGED: {
    cause:
      "The file the command line keeps sign-ins in, where there is no system keychain, is not one it can read: it was edited, or a write to it was cut short.",
  },
  SIGN_IN_KEYCHAIN_DAMAGED: {
    cause:
      "A sign-in the command line kept in the system keychain is not one it can read: it was edited, or kept by a version of the command line that kept it differently.",
  },
  SIGN_OUT_SITE_UNREACHABLE: {
    cause:
      "`nextly logout` could not reach the site, or the site answered with an error, so the sign-in was removed from this machine but stays live on the site.",
  },
});

/** The address given is not a site's https address, nor http on this machine. */
export function signInSiteNotHttps(command: "login" | "logout"): CliError {
  return new CliError("SIGN_IN_SITE_NOT_HTTPS", {
    what: "That is not a site's https address.",
    why: "The command line signs in only over https, or over http to a site on this machine (localhost, 127.0.0.1 or [::1]).",
    next: `Run \`nextly ${command} https://example.com\` with your site's address.`,
  });
}

export function signInSiteUnreachable(site: string): CliError {
  return new CliError("SIGN_IN_SITE_UNREACHABLE", {
    what: `Could not reach ${site} to sign in.`,
    why: "The site did not answer: it may be down, or the address may be wrong.",
    next: "Check the address opens in a browser, then run `nextly login` again.",
  });
}

/**
 * The site answered a call with a redirect. Named by its status and the
 * origin it pointed to, never its path or query, which a site could fill
 * with anything. Both are kept in the error's context too, so `nextly
 * logout` can say the same once it has removed the sign-in here
 * ({@link signedOutHereAfterRedirect}).
 */
export function signInSiteRedirected(
  site: string,
  status: number,
  to: string | null
): CliError {
  return new CliError("SIGN_IN_SITE_REDIRECTED", {
    what: `${site} answered with ${redirectNamed(status, to)}, so the command line stopped.`,
    why: "The command line never follows a redirect: each of its calls carries a sign-in's secret, which would be sent on to wherever the redirect points.",
    next: "If your site has moved, run the command again with its new https address. Otherwise, check what between you and the site redirects its /admin/api routes.",
    context: { status, to },
  });
}

/** "a redirect (308) to https://…", or without the origin when it named none. */
function redirectNamed(status: number, to: string | null): string {
  return to === null
    ? `a redirect (${status})`
    : `a redirect (${status}) to ${to}`;
}

/**
 * `nextly logout` met a redirect: the sign-in is removed from this machine,
 * as when the site cannot be reached, and the site never revoked it. Read
 * from the redirect's own error, so both name the same status and origin.
 */
export function signedOutHereAfterRedirect(
  site: string,
  redirect: CliError
): CliError {
  const { status, to } = redirect.logContext ?? {};
  return new CliError(
    "SIGN_IN_SITE_REDIRECTED",
    {
      what: `${site} answered with ${redirectNamed(
        typeof status === "number" ? status : 0,
        typeof to === "string" ? to : null
      )}, so the sign-in is removed from this machine only.`,
      why: "The command line never follows a redirect with a sign-in's token, so the site could not revoke the sign-in, which stays live there.",
      next: "It ends on its own 90 days after it was made, or after 30 days unused, whichever comes first.",
      context: { status, to },
    },
    redirect
  );
}

export function signInNotStarted(
  site: string,
  siteSaid: string | null
): CliError {
  return new CliError("SIGN_IN_NOT_STARTED", {
    what: `${site} would not start a sign-in.`,
    why:
      siteSaid ?? "The site's answer was not one the command line could read.",
    next: "Check the site runs a version of Nextly with `nextly login`, then try again.",
  });
}

export function signInPageNotOnSite(site: string): CliError {
  return new CliError("SIGN_IN_PAGE_NOT_ON_SITE", {
    what: "The site sent a sign-in address the command line will not open.",
    why: `It is not on ${site}, the only place a sign-in page may be.`,
    next: "Check the site's address, and that nothing between you and the site changes its answers.",
  });
}

export function signInDenied(site: string): CliError {
  return new CliError("SIGN_IN_DENIED", {
    what: `The sign-in to ${site} was denied.`,
    why: "Deny was chosen on the site's sign-in page.",
    next: "Run `nextly login` again and approve it, if you started it.",
  });
}

export function signInTimedOut(site: string): CliError {
  return new CliError("SIGN_IN_TIMED_OUT", {
    what: `The sign-in to ${site} was not approved in time.`,
    why: "A sign-in waits ten minutes for its approval.",
    next: "Run `nextly login` again.",
  });
}

export function phoneSignInOff(site: string): CliError {
  return new CliError("PHONE_SIGN_IN_OFF", {
    what: `${site} does not allow phone sign-in.`,
    why: "The site's configuration turns phone sign-in off.",
    next: "Sign in through the browser instead: run `nextly login` without `--device` on a machine with a browser.",
  });
}

export function signInAccountRefused(site: string): CliError {
  return new CliError("SIGN_IN_ACCOUNT_REFUSED", {
    what: `The account that approved the sign-in can no longer sign in to ${site}.`,
    why: "It was deactivated, or its sessions were ended since the sign-in started.",
    next: "Ask an administrator of the site, then run `nextly login` again.",
  });
}

export function signInNotFinished(
  site: string,
  siteSaid: string | null
): CliError {
  return new CliError("SIGN_IN_NOT_FINISHED", {
    what: `${site} did not finish the sign-in.`,
    why:
      siteSaid ??
      "The site's answer was not a sign-in the command line could keep.",
    next: "Run `nextly login` again.",
  });
}

/**
 * The site did not revoke the sign-in: it could not be reached (`status`
 * null), or it answered with something other than a revoke, named by its
 * status.
 */
export function signOutSiteUnreachable(
  site: string,
  status: number | null = null
): CliError {
  return new CliError("SIGN_OUT_SITE_UNREACHABLE", {
    what:
      status === null
        ? `Could not reach ${site}, so the sign-in is removed from this machine only.`
        : `${site} did not revoke the sign-in (it answered ${status}), so it is removed from this machine only.`,
    why:
      status === null
        ? "The site did not answer, so it could not revoke the sign-in."
        : "The site answered with an error rather than revoking the sign-in, so it stays live there.",
    next: "It ends on its own 90 days after it was made, or after 30 days unused, whichever comes first.",
  });
}

/**
 * The sign-in file could not be read. Named by its path only: the parser's
 * own message quotes the start of what it could not read, which in this file
 * is a token, so nothing of its content is kept or shown.
 */
export function signInFileDamaged(file: string): CliError {
  return new CliError("SIGN_IN_FILE_DAMAGED", {
    what: `The sign-in file ${file} is damaged and cannot be read.`,
    why: "It is not as the command line wrote it: it was edited, or a write to it was cut short.",
    next: "Remove the file, then run `nextly login` again for each site.",
  });
}

/**
 * A keychain entry could not be read. Named by its site only: the entry's
 * content is a sign-in's tokens, so nothing of it is kept or shown.
 */
export function signInKeychainDamaged(issuer: string): CliError {
  return new CliError("SIGN_IN_KEYCHAIN_DAMAGED", {
    what: `The sign-in kept in the system keychain for ${issuer} is damaged and cannot be read.`,
    why: "It is not as the command line wrote it: it was edited, or kept by another version of the command line.",
    next: `Remove the system keychain entry named "nextly" for ${issuer}, then run \`nextly login\` again.`,
  });
}
