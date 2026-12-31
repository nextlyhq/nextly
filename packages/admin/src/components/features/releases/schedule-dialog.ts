/**
 * The scheduling dialog's own rules, without React: how a document goes out,
 * what a release of one is called, what is wrong with a time someone picked,
 * and how a refusal's problems are said.
 *
 * Kept apart from `schedule-publish`, which the editor itself loads to offer
 * "Schedule…": the dialog is loaded only once it is opened, and what only it
 * uses stays in its own chunk rather than in the editor's.
 *
 * @module components/features/releases/schedule-dialog
 */
import { isApiError } from "@admin/lib/api/parseApiError";
import type {
  HiddenReleaseMembers,
  ReleaseMemberAction,
  ReleaseReadinessFinding,
} from "@admin/types/releases";

import { describeHiddenNeedFix, hiddenTotal } from "./release-hidden";
import { refusalProblemText } from "./release-problems";
import { quickChoiceWall } from "./schedule-quick-choices";

/** How a document goes out: on its own, with a release, or in a new one. */
export type ScheduleWay = "own" | "existing" | "new";

/** Why "on its own" is held for a person who may not schedule releases. */
export const OWN_NEEDS_SCHEDULING =
  "Scheduling on its own needs permission to schedule releases.";

/**
 * "Every language moves together: English, Spanish and the shared fields." A
 * release moves the whole document, every language at once.
 */
export function languagesSentence(languages: readonly string[]): string {
  const named =
    languages.length < 2
      ? languages.join("")
      : `${languages.slice(0, -1).join(", ")} and ${languages[languages.length - 1]}`;
  return `Every language moves together: ${named}, and the shared fields.`;
}

/**
 * The hard problems a refusal named, one line each in the release page's
 * words, said to the reader, then how many more are on documents they may not
 * view. Empty for a refusal that names none.
 */
export function refusalLines(
  error: unknown,
  action: ReleaseMemberAction
): string[] {
  if (!isApiError(error) || error.data === undefined) return [];
  const problems = Array.isArray(error.data.problems)
    ? (error.data.problems as Array<{
        code?: unknown;
        detail?: ReleaseReadinessFinding["detail"];
      }>)
    : [];
  const lines = problems
    .filter(
      (
        problem
      ): problem is {
        code: string;
        detail?: ReleaseReadinessFinding["detail"];
      } => typeof problem.code === "string"
    )
    .map(problem => refusalProblemText(problem, action));
  const hidden = Array.isArray(error.data.hidden)
    ? (error.data.hidden as HiddenReleaseMembers[])
    : [];
  const unseen = hiddenTotal(hidden);
  return unseen > 0 ? [...lines, describeHiddenNeedFix(unseen)] : lines;
}

/**
 * The longest release name the server takes, counted as it counts: in UTF-16
 * code units, JavaScript's `length`.
 */
const MAX_RELEASE_TITLE_LENGTH = 255;

/**
 * The name of the release a scheduled document goes into: the document's
 * own title, which is what the releases list and calendar then show beside
 * their "Single document" mark.
 *
 * A title too long for the server is cut at a whole character, so the name
 * never ends in half of an emoji or in part of a joined one such as a family.
 */
export function scheduledReleaseTitle(
  documentTitle: string | undefined
): string {
  const title = documentTitle?.trim() || "Untitled";
  if (title.length <= MAX_RELEASE_TITLE_LENGTH) return title;
  // Room for the ellipsis, which is one unit.
  const room = MAX_RELEASE_TITLE_LENGTH - 1;
  let kept = "";
  for (const character of userCharacters(title)) {
    if (kept.length + character.length > room) break;
    kept += character;
  }
  return `${kept}…`;
}

/**
 * The characters a reader sees: grapheme clusters where the runtime can
 * segment them, otherwise code points, which at least never split a UTF-16
 * pair.
 */
function userCharacters(text: string): Iterable<string> {
  if (typeof Intl.Segmenter !== "function") return Array.from(text);
  const segments = new Intl.Segmenter(undefined, { granularity: "grapheme" });
  return Array.from(segments.segment(text), part => part.segment);
}

/**
 * The time the dialog opens on: the first quick choice, nine in the morning
 * tomorrow on the clock of `zone`. A sensible first answer, read back in
 * words before anything is sent, rather than an empty box to fill.
 */
export function defaultScheduleWall(now: number, zone: string): string {
  return quickChoiceWall("tomorrow", now, zone);
}

/** What is wrong with the chosen time, or `null` when it can be sent. */
export type ScheduleTimeProblem = "missing" | "no-such-time" | "passed";

/**
 * What stops a chosen time being scheduled, given the instant it resolved
 * to (`null` where the zone has no such time, as on a spring-forward night).
 *
 * A passed time is refused rather than warned about: the server refuses it
 * too, and a document meant to go live now has Publish beside this.
 */
export function scheduleTimeProblem(
  wall: string,
  instant: string | null,
  now: number
): ScheduleTimeProblem | null {
  if (wall === "") return "missing";
  if (instant === null) return "no-such-time";
  return new Date(instant).getTime() <= now ? "passed" : null;
}

/** Each problem in words, as the dialog says it. */
export function scheduleTimeProblemText(
  problem: ScheduleTimeProblem,
  zone: string
): string {
  switch (problem) {
    case "missing":
      return "Choose a date and time.";
    case "no-such-time":
      return `That time doesn't exist in ${zone} on that date: the clocks go forward past it. Pick a time before or after.`;
    case "passed":
      return "That time has already passed. Pick a later one, or use Publish to publish now.";
  }
}
