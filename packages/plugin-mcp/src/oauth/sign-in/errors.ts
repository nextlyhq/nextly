/**
 * What the consent page is told when a sign-in request can't go on. Each code
 * has one status and one message, the site's own words, so nothing an app
 * sent and nothing the site learned while fetching reaches the page; why
 * exactly goes to the log.
 *
 * @module oauth/sign-in/errors
 */
import { NextlyError } from "@nextlyhq/plugin-sdk";

/** The codes. */
export type SignInErrorCode =
  | "MCP_SIGN_IN_EXPIRED"
  | "MCP_SIGN_IN_USED"
  | "MCP_SIGN_IN_NOT_ALLOWED"
  | "MCP_SIGN_IN_APP_UNKNOWN"
  | "MCP_SIGN_IN_APP_BLOCKED"
  | "MCP_SIGN_IN_TRY_AGAIN"
  | "MCP_SIGN_IN_APP_NOT_CHECKED"
  | "MCP_SIGN_IN_APP_UNUSABLE"
  | "MCP_SIGN_IN_RETURN_REFUSED"
  | "MCP_SIGN_IN_DETAILS_CHANGED"
  | "MCP_SIGN_IN_LEVEL_NOT_OFFERED"
  | "MCP_SIGN_IN_CONTENT_NOT_OFFERED"
  | "MCP_SIGN_IN_CLOSED"
  | "MCP_SIGN_IN_OFF";

/** Each code's status and message. */
const CODES: Readonly<Record<SignInErrorCode, readonly [number, string]>> = {
  /** Run out, never made, or another person's: told apart to nobody. */
  MCP_SIGN_IN_EXPIRED: [
    410,
    "This request has expired. Start again from the app.",
  ],
  /** Told only to the person who answered it. */
  MCP_SIGN_IN_USED: [
    410,
    "You already answered this request. Start again from the app.",
  ],
  /** The app isn't checked before this, so nothing here can name it. */
  MCP_SIGN_IN_NOT_ALLOWED: [403, "You can't connect AI apps to this site."],
  MCP_SIGN_IN_APP_UNKNOWN: [
    400,
    "This site doesn't know the app. Someone who manages AI access can add it.",
  ],
  /** `data.name` is the app's name as it was when it was blocked. */
  MCP_SIGN_IN_APP_BLOCKED: [
    403,
    "This site doesn't let anyone connect this app.",
  ],
  MCP_SIGN_IN_TRY_AGAIN: [
    503,
    "This site can't connect an app right now. Try again in a few minutes.",
  ],
  /**
   * Whatever kept the site from reading the app's details, never saying what:
   * an address on a private network and one that doesn't answer look alike.
   */
  MCP_SIGN_IN_APP_NOT_CHECKED: [
    502,
    "The app's details couldn't be checked. Try again in a few minutes.",
  ],
  /** The details were read, and trying again changes nothing. */
  MCP_SIGN_IN_APP_UNUSABLE: [
    400,
    "The app's details can't be used on this site. Whoever makes the app has to change them.",
  ],
  MCP_SIGN_IN_RETURN_REFUSED: [
    400,
    "The app asked to return to an address it may not use.",
  ],
  MCP_SIGN_IN_DETAILS_CHANGED: [
    409,
    "The app's details have changed. Look at them again before you decide.",
  ],
  MCP_SIGN_IN_LEVEL_NOT_OFFERED: [
    403,
    "On this site you can't give an app that much access.",
  ],
  MCP_SIGN_IN_CONTENT_NOT_OFFERED: [
    409,
    "What you can read has changed. Look at it again before you decide.",
  ],
  /** `data.reason` says `off` or `paused`. */
  MCP_SIGN_IN_CLOSED: [403, "AI apps can't connect right now."],
  /** The site's config doesn't list the plugin, so it serves no sign-in. */
  MCP_SIGN_IN_OFF: [403, "No AI app can connect to this site yet."],
};

/** The error for `code`; `reason` is for the log, `data` for the page. */
export function signInError(
  code: SignInErrorCode,
  reason: string,
  data?: Record<string, unknown>
): NextlyError {
  const [statusCode, publicMessage] = CODES[code];
  return new NextlyError({
    code,
    statusCode,
    publicMessage,
    ...(data === undefined ? {} : { publicData: data }),
    logContext: { reason: `mcp-sign-in-${reason}` },
  });
}
