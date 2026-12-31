/**
 * Where each thing the site refuses about an app added by hand is said: beside
 * the name, beside the return addresses with the line it is about, or over the
 * form for the rest, such as a name another app has.
 *
 * @module admin/by-hand/refusals
 */
import {
  apiErrorMessage,
  isApiError,
  validationIssues,
} from "@nextlyhq/plugin-sdk/admin";

import * as words from "../status/words";

/** What was refused, by where it is said: a sentence for each problem. */
export interface Refusals {
  readonly name?: readonly string[];
  readonly redirectUris?: readonly string[];
  readonly form?: string;
}

/** The place of an address in the list sent, in a problem's path. */
const PLACE = /^redirectUris(?:\[(\d+)\]|\.(\d+))?$/;

/**
 * What `error` says of the name and of the addresses, which were sent from
 * these `lines` of the field. A failure that isn't the site's answer says so:
 * what the browser calls it helps nobody, and the app may be there.
 */
export function refusalsOf(error: unknown, lines: readonly number[]): Refusals {
  if (!isApiError(error)) return { form: words.ADD_UNANSWERED };
  const name: string[] = [];
  const redirectUris: string[] = [];
  for (const { path = "", message } of validationIssues(error)) {
    if (message === undefined) continue;
    if (path === "name") name.push(message);
    const place = PLACE.exec(path);
    if (place === null) continue;
    const line = lines[Number(place[1] ?? place[2])];
    // Which one is plain where there is one alone.
    redirectUris.push(
      line === undefined || lines.length === 1
        ? message
        : words.atLine(line, message)
    );
  }
  if (name.length === 0 && redirectUris.length === 0) {
    return { form: apiErrorMessage(error, words.NOT_ADDED) };
  }
  return {
    ...(name.length === 0 ? {} : { name }),
    ...(redirectUris.length === 0 ? {} : { redirectUris }),
  };
}
