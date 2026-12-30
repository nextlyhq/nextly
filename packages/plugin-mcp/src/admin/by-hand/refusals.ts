/**
 * Where each thing the site refuses about an app added by hand is said: beside
 * the name, beside the return addresses with the one it is about, or over the
 * form for the rest, such as a name another app has.
 *
 * @module admin/by-hand/refusals
 */
import { apiErrorMessage, validationIssues } from "@nextlyhq/plugin-sdk/admin";

import * as words from "../status/words";

/** What was refused, by where it is said. */
export interface Refusals {
  readonly name?: string;
  readonly redirectUris?: string;
  readonly form?: string;
}

/** The place of an address in the list sent, in a problem's path. */
const PLACE = /^redirectUris(?:\[(\d+)\]|\.(\d+))?$/;

/** What `error` says of the name and of the `sent` addresses. */
export function refusalsOf(error: unknown, sent: readonly string[]): Refusals {
  const name: string[] = [];
  const addresses: string[] = [];
  for (const { path = "", message } of validationIssues(error)) {
    if (message === undefined) continue;
    if (path === "name") name.push(message);
    const place = PLACE.exec(path);
    if (place === null) continue;
    const about = sent[Number(place[1] ?? place[2])];
    // Which one is plain where there is one alone.
    addresses.push(
      about === undefined || sent.length === 1
        ? message
        : `${about}: ${message}`
    );
  }
  if (name.length === 0 && addresses.length === 0) {
    return { form: apiErrorMessage(error, words.NOT_ADDED) };
  }
  return {
    ...(name.length === 0 ? {} : { name: name.join(" ") }),
    ...(addresses.length === 0 ? {} : { redirectUris: addresses.join(" ") }),
  };
}
