/**
 * Every word the consent page says, in one place. An app's name is the app's
 * own claim: the heading puts it in quotation marks, and the page says who
 * published it straight under it.
 *
 * @module admin/consent/words
 */
import type { AskAnswer } from "../../oauth/sign-in/consent-request";

/** The docs on what a site that writes its own headers has to send. */
export const FRAMING_DOCS =
  "https://nextlyhq.com/docs/configuration/nextly-config#pages-nobody-may-frame";

/**
 * A name in quotation marks. Double marks of its own become single ones, so it
 * can't close the pair and go on in the page's voice.
 */
export const quoted = (name: string): string =>
  `“${name.replace(/["“”„‟«»＂″‶〝〞〟❝❞]/g, "’")}”`;

export const wantsToConnect = (app: string, site: string): string =>
  `${quoted(app)} wants to connect to ${site}`;

export const ON_THIS_COMPUTER = "An app on this computer";
export const PUBLISHED_BY = "App details published by";
export const SENDS_BACK = "Sends you back to";
export const SENDS_BACK_HERE = "Sends you back to an app on this computer";
export const NOT_VERIFIED = "Name given by the app, not verified";

export const actsAs = (person: string | null): string =>
  person === null
    ? "Acts as you, and never does more than you can"
    : `Acts as you, ${person}, and never does more than you can`;

export const DETAILS_CHANGED =
  "The app’s details have changed since you last connected it";

/** The warnings above the buttons, each where its facts say so. */
export function warningsOf(app: AskAnswer["app"]): string[] {
  const lines: string[] = [];
  const siteDomain = app.publishedOnSiteDomain
    ? app.publishedBy?.domain
    : app.returnsToSiteDomain
      ? app.returnsTo.domain
      : undefined;
  if (siteDomain !== undefined) {
    lines.push(
      `This address belongs to ${siteDomain}, but this app isn’t part of your site. Allow it only if you know who runs it.`
    );
  }
  // An app on this computer is said to be one, with a warning of its own.
  if (app.hostsDiffer && !app.returnsToThisComputer) {
    lines.push(
      "This app’s details come from one address, and it sends you back to another. Allow it only if you know both."
    );
  }
  return lines;
}

export const LOCAL_WARNING =
  "This address is on the computer you’re using. Allow it only if you started this app yourself.";

export const mayDo = (app: string): string => `What ${app} may do`;

export const LEVEL_WORDS = {
  read: {
    name: "Read only",
    does: "Find and read your content and media. Change nothing.",
  },
  draft: {
    name: "Read and write drafts",
    does: "Also create and edit drafts and upload media. It can’t publish or delete.",
  },
} as const;

export const askedOnlyToRead = (app: string): string =>
  `${app} asked only to read.`;

/** Why an app that asked for drafts can't have them here. */
export const draftsWithheldFor = (app: string, by: "site" | "role"): string =>
  by === "site"
    ? `${app} asked to write drafts too. On this site AI apps can only read for now; an owner can change that in Settings › AI › Access.`
    : `${app} asked to write drafts too. Your role can’t create drafts, so it can only read.`;

export const CAN_SEE = "What it can see";
export const LATER_NOT_INCLUDED = "Collections added later aren’t included.";
export const CHOOSE_ONE = "Choose at least one.";

/** What is chosen of what the person can read. */
export function chosenOf(chosen: number, all: number): string {
  if (chosen < all) return `${chosen} of ${all} collections and Singles`;
  return all === 1
    ? "The one thing you can read"
    : `All ${all} collections and Singles you can read`;
}

export const tooManyForOne = (all: number, most: number): string =>
  `You can read ${all} collections and Singles. An app can be given ${most} at most, so choose which.`;
export const chooseFewer = (most: number): string => `Choose ${most} at most.`;

export const nothingToRead = (app: string): string =>
  `There’s nothing ${app} could read as you.`;
export const NOTHING_TO_READ_WHY =
  "Your role can’t read any collections or Singles on this site. Ask an owner if you need access.";
/** For whoever helps: what stands under it is never needed to decide. */
export const TECHNICAL = "Technical details";
export const clientIdOf = (clientId: string): string => `Client ID ${clientId}`;

export const goBackTo = (app: string): string => `Go back to ${app}`;

export const LASTS =
  "Stays connected for up to 90 days. Disconnect it any time in Settings › AI › Access.";

/** In place of "Allow", on a site whose headers let another site frame the page. */
export const CANT_ALLOW_HERE =
  "“Allow” isn’t shown, because another website could show this page inside its own and have you press it unseen. Whoever looks after this site can fix that.";
export const CANT_ALLOW_HOW = "What the site has to send";

export const wrongRequest = (app: string): string =>
  `${quoted(app)} can’t be connected`;
export const WRONG_REQUEST_WHY =
  "The app’s own request was wrong, so there is nothing to allow and nothing was shared. Going back tells the app so.";

/** The page on which AI access is managed. */
export const ACCESS_PAGE = "/admin/settings/ai/access";
export const ACCESS = "Settings › AI › Access";
export const OPEN_ACCESS = "Open AI access";
export const TRY_AGAIN = "Try again";

export const isConnected = (app: string): string => `${app} is connected`;
export const wasNotConnected = (app: string): string =>
  `${app} wasn’t connected`;
export const hasBeenTold = (app: string): string =>
  `Nothing was shared, and ${app} has been told.`;
export const takingYouBack = (app: string): string =>
  `Taking you back to ${app}…`;
export const backTo = (app: string): string => `Back to ${app}`;
export const MANAGE = "Manage or disconnect it any time in";
/** Said to a screen reader with that link, after its words. */
export const NEW_TAB = "(opens in a new tab)";

/** What a person allowed an app. */
export interface Granted {
  readonly level: keyof typeof LEVEL_WORDS;
  /** How many collections and Singles, of how many they can read. */
  readonly chosen: number;
  readonly all: number;
}

export function whatItCan(
  { level, chosen, all }: Granted,
  site: string
): string {
  const does = level === "draft" ? "read and write drafts in" : "read";
  const what =
    all === 1
      ? "the one thing you can read"
      : `${chosen === all ? `all ${all}` : `${chosen} of ${all}`} collections and Singles`;
  return `It can ${does} ${what} on ${site}, as you.`;
}
