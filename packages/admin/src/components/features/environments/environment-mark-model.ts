/**
 * What the environment mark draws on every page, read from the held route's
 * answer (`GET /api/environment/held`), which carries the site's environment
 * facts (`site`) beside whether it is held:
 *
 * - local and staging: a strip across the top of the window, in the
 *   environment's colour, with its name in words;
 * - production: a calm "Live" label in the top bar, with no strip and no
 *   colour;
 * - held, in any environment: the strip is red, with "HELD" in words. Red
 *   means held and nothing else.
 *
 * The site's own label for its environment (`admin.environment.label`) is
 * shown beside the name. The colour always comes from the environment: the
 * config's `tone` is never read.
 *
 * In the shell every page shares, so it holds only what decides whether a
 * mark is drawn and where; the mark's words are `environment-mark-words.ts`,
 * fetched with the mark as drawn, and its details read the rest
 * (`environment-details-model.ts`).
 *
 * @module components/features/environments/environment-mark-model
 */

import { isRecord, isText } from "../dashboard/answer-guards";

/** One of the three environments, as the server names them. */
export type HeldEnvironment = "local" | "staging" | "production";

const ENVIRONMENTS: readonly HeldEnvironment[] = [
  "local",
  "staging",
  "production",
];

/** Whether `value` names one of the three environments. */
export const isHeldEnvironment = (value: unknown): value is HeldEnvironment =>
  ENVIRONMENTS.some(environment => environment === value);

/** The mark, read. */
export interface EnvironmentMark {
  /**
   * The site's environment, or null where `NEXTLY_ENV` holds a value that
   * isn't one: the site then has no environment, and is held.
   */
  environment: HeldEnvironment | null;
  /** The site's own name for its environment, from its config. */
  label: string | null;
  held: boolean;
}

/** How the mark is coloured: by its environment, or plain. */
export type MarkColour = "local" | "staging" | "plain";

/**
 * The mark from the server's answer, or null where it can't be read: an
 * answer this admin can't read draws no mark rather than a wrong one.
 */
export function parseEnvironmentMark(answer: unknown): EnvironmentMark | null {
  if (!isRecord(answer) || !isRecord(answer.site)) return null;
  const { site } = answer;
  if (!isHeldEnvironment(site.environment)) return null;
  const held = answer.held === true;
  // A bad `NEXTLY_ENV` holds the site: the environment the host or the
  // database gave instead is not the site's, so the mark names none.
  const none =
    held &&
    isRecord(answer.reason) &&
    answer.reason.kind === "unknown-environment-value";
  return {
    environment: none ? null : site.environment,
    label: isText(site.label) ? site.label : null,
    held,
  };
}

/** The environment's own colour: local blue, staging amber, otherwise none. */
export function markColour(environment: HeldEnvironment | null): MarkColour {
  return environment === "local" || environment === "staging"
    ? environment
    : "plain";
}

/** Whether the strip shows: on local and staging, and on any held site. */
export function showsStrip(mark: EnvironmentMark): boolean {
  return mark.held || markColour(mark.environment) !== "plain";
}

/** Whether the top bar's label shows: on production, and where there is no environment. */
export function showsBarLabel(mark: EnvironmentMark): boolean {
  return markColour(mark.environment) === "plain";
}
