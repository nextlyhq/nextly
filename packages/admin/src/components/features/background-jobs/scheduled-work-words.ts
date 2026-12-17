/**
 * The words the scheduled-work warnings say, worked out from the read's
 * answer alone, so Background Jobs, a scheduled document, Releases and the
 * schedule dialogs say the same thing in the same way.
 *
 * Nothing here decides whether scheduled work is late: that is the server's
 * answer, and these only say it.
 *
 * @module components/features/background-jobs/scheduled-work-words
 */

import type {
  ScheduledWorkAnswer,
  ScheduledWorkLevel,
  ScheduledWorkRunOutcome,
} from "@admin/hooks/queries/useScheduledWork";
import { formatGlobalDateTime } from "@admin/lib/dates/format";

import { formatJobAge } from "./jobStatus";

/** The sentence every warning about a scheduled item opens with. */
export const WONT_GO_OUT_ON_TIME =
  "Scheduled publishing isn’t running; this won’t go out on time.";

/** What a person who can't fix it is asked to do. */
export const ASK_AN_ADMINISTRATOR = "Ask an administrator to fix it.";

/**
 * What a warning shows to its viewer: everything, to someone who can fix it;
 * only that it is happening, to anyone else. `null` when nothing is shown.
 */
export type ScheduledWorkWarning =
  | {
      canFix: true;
      level: Exclude<ScheduledWorkLevel, "none">;
      lastPassStartedAt: string | null;
      missedReleases: number;
    }
  | { canFix: false };

/**
 * The warning `answer` gives its viewer. A site-wide answer warns while its
 * level is late or not running; on a document's screen it warns only when
 * `scheduledHere` says a scheduled release holds that document. A document
 * reader's answer already says whether their document is held up.
 */
export function scheduledWorkWarning(
  answer: ScheduledWorkAnswer | null | undefined,
  scheduledHere = true
): ScheduledWorkWarning | null {
  if (answer === null || answer === undefined) return null;
  if (answer.access === "document") {
    return answer.delayed ? { canFix: false } : null;
  }
  if (answer.level === "none" || !scheduledHere) return null;
  if (answer.access === "releases") return { canFix: false };
  return {
    canFix: true,
    level: answer.level,
    lastPassStartedAt: answer.lastPassStartedAt,
    missedReleases: answer.missedReleases,
  };
}

/** One day: past it, "at 10:58" no longer says which day. */
const DAY_MS = 86_400_000;

/**
 * "Last ran 42 minutes ago, at 10:58." or "Never ran." — when the last pass
 * started, with the time of day where it was within the last day and the
 * date and time where it was longer ago. `withTime` off gives the short
 * form the strips use, "Last ran 42 minutes ago."
 */
export function lastRanSentence(
  lastPassStartedAt: string | null,
  now: number,
  withTime = true
): string {
  if (lastPassStartedAt === null) return "Never ran.";
  const then = Date.parse(lastPassStartedAt);
  if (Number.isNaN(then)) return "Never ran.";
  const age = formatJobAge(lastPassStartedAt, new Date(now));
  if (!withTime) return `Last ran ${age}.`;
  const at =
    now - then < DAY_MS
      ? `at ${formatGlobalDateTime(then, { hour: "2-digit", minute: "2-digit" })}`
      : `on ${formatGlobalDateTime(then)}`;
  return `Last ran ${age}, ${at}.`;
}

/** "1 job" or "3 jobs". */
export function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/**
 * How many scheduled releases were missed, said as a sentence for the
 * Releases strip: "1 scheduled release hasn’t gone out." Empty for none.
 */
export function missedSentence(missedReleases: number): string {
  if (missedReleases <= 0) return "";
  return `${plural(missedReleases, "scheduled release hasn’t", "scheduled releases haven’t")} gone out.`;
}

/** What Run now's toast says once the pass has answered. */
export function runOutcomeWords(outcome: ScheduledWorkRunOutcome): {
  title: string;
  description: string;
} {
  const { result, stillWarns } = outcome;
  const parts: string[] = [];
  if (result.claimed === 0) parts.push("Nothing was waiting to run.");
  else {
    parts.push(`${plural(result.done, "job", "jobs")} ran.`);
    if (result.failed > 0) parts.push(`${result.failed} failed.`);
    if (result.retried > 0) {
      parts.push(`${result.retried} will be tried again.`);
    }
  }
  parts.push(
    stillWarns
      ? "Some work is still waiting, so the warning stays."
      : "The warning is gone."
  );
  return { title: "Scheduled work ran", description: parts.join(" ") };
}
