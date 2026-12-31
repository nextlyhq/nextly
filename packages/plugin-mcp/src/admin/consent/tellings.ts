/**
 * What the page tells a person whose request can't go on, by the code the site
 * refused it with. Where the site hasn't checked the app yet, the words say
 * "the app" and nothing leads back to it.
 *
 * @module admin/consent/tellings
 */
import { isApiError } from "@nextlyhq/plugin-sdk/admin";

import type { SignInErrorCode } from "../../oauth/sign-in/errors";

import type { IconName } from "./icons";
import type { AskedAgain } from "./use-consent";

/** One card's words. */
export interface Telling {
  readonly tone: "done" | "no" | "wait";
  readonly icon: IconName;
  readonly heading: string;
  readonly lines: readonly string[];
  /** The one button under them, where there is something to do here. */
  readonly action: "retry" | "open-access" | null;
  /** For whoever helps: the code and the request's id. */
  readonly details: string | null;
}

type Words = Omit<Telling, "details">;

const CLOSE = "You can close this tab.";

/** The codes that end a request; after the others it is asked again. */
type Ending = Exclude<SignInErrorCode, AskedAgain>;

/** The words for each of them. */
const TELLINGS: Readonly<
  Record<Ending, (site: string, data: Record<string, unknown>) => Words>
> = {
  MCP_SIGN_IN_EXPIRED: () => ({
    tone: "wait",
    icon: "expired",
    heading: "This request has expired",
    lines: [
      "Connection requests last 10 minutes, and nothing was shared. Go back to the app and connect again.",
    ],
    action: null,
  }),
  MCP_SIGN_IN_USED: () => ({
    tone: "wait",
    icon: "used",
    heading: "This request was already used",
    lines: [
      "Each request works once. If the app isn’t connected, go back to it and connect again.",
    ],
    action: null,
  }),
  MCP_SIGN_IN_RETURN_REFUSED: () => ({
    tone: "wait",
    icon: "warning",
    heading: "This app can’t be sent back safely",
    lines: [
      "The app that sent you here asked to return to an address it didn’t register, so you weren’t sent anywhere and nothing was shared.",
      "If you didn’t just connect an app, you can close this tab.",
    ],
    action: null,
  }),
  MCP_SIGN_IN_APP_UNKNOWN: site => ({
    tone: "no",
    icon: "no",
    heading: "The app couldn’t be connected",
    lines: [
      `${site} doesn’t know this app, and nothing was shared. Someone with “Manage AI access” can add it.`,
      CLOSE,
    ],
    action: null,
  }),
  MCP_SIGN_IN_APP_NOT_CHECKED: () => ({
    tone: "wait",
    icon: "warning",
    heading: "The app couldn’t be connected",
    lines: [
      "Its details couldn’t be checked, and nothing was shared. Try again in a few minutes.",
    ],
    action: "retry",
  }),
  MCP_SIGN_IN_APP_UNUSABLE: site => ({
    tone: "no",
    icon: "no",
    heading: "This app can’t be connected",
    lines: [
      `Something in the app’s own details keeps it from working with ${site}. Nothing was shared.`,
      `Only whoever makes the app can change that. ${CLOSE}`,
    ],
    action: null,
  }),
  MCP_SIGN_IN_TRY_AGAIN: () => ({
    tone: "wait",
    icon: "warning",
    heading: "AI apps can’t connect right now",
    lines: ["Nothing was shared. Try again in a few minutes."],
    action: "retry",
  }),
  MCP_SIGN_IN_NOT_ALLOWED: site => ({
    tone: "no",
    icon: "locked",
    heading: `You can’t connect AI apps to ${site}`,
    lines: [
      "This site lets only some roles connect AI apps, and yours isn’t one of them. Nothing was shared with the app.",
      `Someone with “Manage AI access” can change this in Settings › AI › Access. ${CLOSE}`,
    ],
    action: null,
  }),
  MCP_SIGN_IN_APP_BLOCKED: (site, { name }) => ({
    tone: "no",
    icon: "no",
    heading: `${typeof name === "string" ? name : "This app"} is blocked on ${site}`,
    lines: [
      "This site doesn’t let anyone connect this app. Nothing was shared.",
      `If you need it, ask someone with “Manage AI access”. ${CLOSE}`,
    ],
    action: null,
  }),
  MCP_SIGN_IN_CLOSED: (site, { reason, mayChange }) =>
    reason === "paused"
      ? {
          tone: "wait",
          icon: "paused",
          heading: "AI apps can’t connect right now",
          lines: [
            "Agents are paused on this site. Nothing was shared.",
            mayChange === true
              ? "Connecting works again once you resume them in Settings › AI › Access."
              : "Connecting works again once someone with “Manage AI access” resumes them.",
          ],
          action: mayChange === true ? "open-access" : null,
        }
      : {
          tone: "no",
          icon: "off",
          heading: `AI apps can’t connect to ${site}`,
          lines: [
            "AI access is Off on this site, so the app can’t connect. Nothing was shared.",
            mayChange === true
              ? "You can turn it on in Settings › AI › Access, then connect again from the app."
              : `Someone with “Manage AI access” can turn it on in Settings › AI › Access. ${CLOSE}`,
          ],
          action: mayChange === true ? "open-access" : null,
        },
  // An app has no way here then: the page was opened by its address, or by an
  // app that asked before sign-in was turned off.
  MCP_SIGN_IN_OFF: () => ({
    tone: "no",
    icon: "off",
    heading: "Sign-in is off",
    lines: ["No AI app can connect to this site yet.", CLOSE],
    action: null,
  }),
};

const isEnding = (code: string): code is Ending =>
  Object.hasOwn(TELLINGS, code);

/** The card for a request that failed with `error`. */
export function tellingOf(error: unknown, site: string): Telling {
  const known = isApiError(error) ? error : null;
  const code = known?.code ?? "";
  const words = isEnding(code)
    ? TELLINGS[code](site, known?.data ?? {})
    : undefined;
  return {
    ...(words ?? {
      tone: "wait",
      icon: "warning",
      heading: "The app couldn’t be connected",
      lines: [
        `Something went wrong on ${site}. Nothing was shared. Try again; if it keeps happening, tell an owner.`,
      ],
      action: "retry",
    }),
    details:
      known === null
        ? null
        : [code, known.requestId && `Request ID ${known.requestId}`]
            .filter(Boolean)
            .join(" · "),
  };
}
