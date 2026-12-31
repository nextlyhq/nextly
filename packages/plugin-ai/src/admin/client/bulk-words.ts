/**
 * What the screens of a job over many entries say, worked out from what the
 * package's routes answer and the few words a feature gives of its own work.
 * Pure, so each sentence is tested apart from the screens that show it.
 *
 * @module admin/client/bulk-words
 */
import type { BudgetLeft, JobDetail, JobEstimate } from "../contract";

import { count, KIND_NAMES, ROLE_WORDS, usd } from "./words";

/**
 * @experimental A feature's own words for its job, as its sentences are made
 * of them: "Write alt text for 214 images?", "Writing alt text for 214
 * images", "Alt text is ready for review".
 */
export interface AIBulkWords {
  /** What to do, as the question begins: `Write alt text`. */
  readonly ask: string;
  /** The same under way: `Writing alt text`. */
  readonly doing: string;
  /** What is made: `Alt text`. */
  readonly made: string;
  /** One entry, and several: `image` and `images`. */
  readonly one: string;
  readonly many: string;
}

/** `214 images`, `1 image`. */
export function things(words: AIBulkWords, entries: number): string {
  return `${count(entries)} ${entries === 1 ? words.one : words.many}`;
}

const capital = (text: string): string =>
  text.charAt(0).toUpperCase() + text.slice(1);
const small = (text: string): string =>
  text.charAt(0).toLowerCase() + text.slice(1);

/** One line of the estimate: what it is, its value, and what goes beside the value. */
export interface EstimateRow {
  readonly label: string;
  readonly value: string;
  readonly note?: string;
  /** The line a person decides on. */
  readonly strong?: boolean;
}

/** Who is asked, as the send line names it: `OpenAI (Vision, gpt-5.1-mini)`. */
function asked({ provider, role, model }: JobEstimate): string {
  const name = Object.entries(KIND_NAMES).find(([kind]) => kind === provider);
  return `${name?.[1] ?? provider} (${ROLE_WORDS[role].name}, ${model})`;
}

/** The estimate's lines, those that say nothing left out. */
export function estimateRows(
  estimate: JobEstimate,
  words: AIBulkWords
): EstimateRow[] {
  const { entries, saved, cannotRun, notLooked, toSend, costMicroUsd } =
    estimate;
  return [
    { label: capital(words.many), value: count(entries) },
    {
      label: "Already have a saved result",
      value: count(saved),
      note: "no cost",
    },
    ...(cannotRun === 0
      ? []
      : [
          {
            label: "Can’t have a result",
            value: count(cannotRun),
            note: "no cost",
          },
        ]),
    { label: `To send to ${asked(estimate)}`, value: count(toSend) },
    ...(notLooked === 0
      ? []
      : [
          {
            label: "Of these, not looked at yet",
            value: count(notLooked),
            note: "counted as paid",
          },
        ]),
    {
      label: "Estimated cost",
      value: costMicroUsd === null ? "not known" : usd(costMicroUsd),
      ...(costMicroUsd === null ? { note: "the model has no price" } : {}),
      strong: true,
    },
  ];
}

/** Each budget's name on the estimate. */
function budgetName({ budget }: BudgetLeft, words: AIBulkWords): string {
  if (budget === "site") return "Site budget";
  return budget === "person" ? "Your budget" : `${words.made} budget`;
}

/** The budgets' lines. One whose amounts the reader isn't told says only whether it has enough. */
export function budgetRows(
  budgets: readonly BudgetLeft[],
  words: AIBulkWords
): EstimateRow[] {
  return budgets.map(each => {
    const label = budgetName(each, words);
    const { applies, leftMicroUsd, limitMicroUsd, over } = each;
    if (!applies) return { label, value: "none set" };
    if (leftMicroUsd === null || limitMicroUsd === null) {
      return {
        label,
        value: over ? "less left than this may cost" : "enough left",
      };
    }
    return {
      label,
      value: `${usd(leftMicroUsd)} left of ${usd(limitMicroUsd)}`,
    };
  });
}

/** The warning over a budget with less left than the job may cost, or null. */
export function overBudgetLine(
  { overBudget, budgets }: Pick<JobEstimate, "overBudget" | "budgets">,
  words: AIBulkWords
): string | null {
  const over = budgets.find(each => each.budget === overBudget);
  if (over === undefined) return null;
  const whose = {
    site: "the site budget has",
    person: "your budget has",
    task: `the ${small(words.made)} budget has`,
  }[over.budget];
  const amounts =
    over.leftMicroUsd === null || over.limitMicroUsd === null
      ? ""
      : ` (${usd(over.leftMicroUsd)} of ${usd(over.limitMicroUsd)})`;
  return `This is more than ${whose} left${amounts}. It will pause when the budget runs out, keeping what’s done.`;
}

/** Whether the job can't start for want of a price: a budget can't be held to a cost nobody knows. */
export function needsPrice({
  costMicroUsd,
  budgets,
}: Pick<JobEstimate, "costMicroUsd" | "budgets">): boolean {
  return costMicroUsd === null && budgets.some(each => each.applies);
}

/** How a job looks: under way, waiting for somebody, or over. */
export type JobLook = "going" | "attention" | "over";

/** A job as its card says it. */
export interface JobSaid {
  readonly look: JobLook;
  readonly title: string;
  /** What to know or do next. */
  readonly note: string | null;
}

/** The first sentence of `text`, and the rest. */
function firstSentence(text: string): [string, string | null] {
  const end = text.indexOf(". ");
  return end === -1
    ? [text.replace(/\.$/, ""), null]
    : [text.slice(0, end), text.slice(end + 2)];
}

/** An error's words, without the code a program reads. */
const withoutCode = (error: string): string =>
  error.replace(/^[A-Z][A-Z0-9_]+: /, "");

const IN_BACKGROUND =
  "It runs in the background. You can leave this page; the job goes on.";

/** Why a job paused, and how it goes on. */
function pausedSaid({ pause }: JobDetail): JobSaid {
  const [why, next] = firstSentence(pause?.text ?? "Resume it to go on.");
  return { look: "attention", title: `Paused: ${why}`, note: next };
}

/** What came of a job that is through: nothing, all decided on, or some to review. */
function doneSaid(job: JobDetail, words: AIBulkWords): JobSaid {
  if (job.done === 0) {
    return {
      look: "over",
      title: `No ${small(words.made)} could be made`,
      note: null,
    };
  }
  if (job.waitingForReview === 0) {
    return {
      look: "over",
      title: `${words.made} is done`,
      note: "Nothing of it waits for review any more.",
    };
  }
  return {
    look: "over",
    title: `${words.made} is ready for review`,
    note: null,
  };
}

/** What a job under way does now: stops, waits for its turn, or works. */
function goingSaid(job: JobDetail, words: AIBulkWords): JobSaid {
  if (job.stopping) {
    return {
      look: "going",
      title: "Stopping",
      note: `It stops once the ${words.one} under way is finished.`,
    };
  }
  const doing = `${words.doing} for ${things(words, job.entries)}`;
  if (job.waitsForTurn) {
    return {
      look: "going",
      title: `Waiting: ${small(doing)}`,
      note: job.behindPaused
        ? "The job in front of it is paused. This one starts once that one is resumed and finished, or cancelled."
        : "Another job of this kind is first. This one starts once that one is finished or cancelled.",
    };
  }
  return {
    look: "going",
    title: doing,
    // Not so on a site that runs no background work, which the card says.
    note: job.noRunner === null ? IN_BACKGROUND : null,
  };
}

/** What a job's card says at its top, for the state it is in. */
export function jobSaid(job: JobDetail, words: AIBulkWords): JobSaid {
  const unfinished = `Stopped: ${small(words.made)} isn’t finished`;
  if (isStalled(job)) {
    return {
      look: "attention",
      title: unfinished,
      note: "What ran it stopped part-way. What’s done is kept. Resume it to go on.",
    };
  }
  switch (job.state) {
    case "paused":
      return pausedSaid(job);
    case "failed":
      return {
        look: "attention",
        title: unfinished,
        note: job.error === null ? null : withoutCode(job.error),
      };
    case "cancelled":
      return {
        look: "over",
        title: "Cancelled",
        note:
          job.done === 0 ? "Nothing was done." : "What was finished is kept.",
      };
    case "done":
      return doneSaid(job, words);
    default:
      return goingSaid(job, words);
  }
}

/** A figure on a job's card: the number, and what it counts. */
export interface Figure {
  readonly value: string;
  readonly says: string;
}

/**
 * What it cost, as estimated: said to be unknown where a model has no price,
 * and to leave that out where only some of it is.
 */
function cost(
  { costMicroUsd, unpriced }: JobDetail,
  so: "so far" | "in all"
): Figure {
  if (unpriced && costMicroUsd === 0) {
    return { value: "Cost", says: "not known: the model has no price" };
  }
  return {
    value: usd(costMicroUsd),
    says: unpriced
      ? `${so} (estimated), without what had no price`
      : `${so} (estimated)`,
  };
}

/** The figures on a job's card, for the state it is in. */
export function jobFigures(job: JobDetail): Figure[] {
  const failed = { value: count(job.failed), says: "failed" };
  if (job.state === "done") {
    // Somebody else's results aren't said to be the reader's to review: they
    // may not be shown them.
    const review = job.startedByYou ? "your review" : "review";
    return [
      {
        value: count(job.waitingForReview),
        says: `${job.waitingForReview === 1 ? "waits" : "wait"} for ${review}`,
      },
      failed,
      cost(job, "in all"),
    ];
  }
  return [
    { value: count(job.done), says: "done" },
    failed,
    { value: count(job.left), says: "left" },
    cost(job, job.state === "cancelled" ? "in all" : "so far"),
  ];
}

/** What a job waits for on a site where nothing runs background work. */
export function noRunnerWords({
  maySteer,
}: Pick<JobDetail, "maySteer">): string {
  return maySteer
    ? "Nothing runs this site’s background work, so the job moves only while this page is open."
    : "Nothing runs this site’s background work, so the job may stand still.";
}

/** What a cancel does, before it is made: what is kept, and what isn't done. */
export function cancelWords(
  {
    done,
    left,
    state,
    waitingForReview,
  }: Pick<JobDetail, "done" | "left" | "state" | "waitingForReview">,
  words: AIBulkWords
): string {
  const rest = `The ${things(words, left)} left ${left === 1 ? "isn’t" : "aren’t"} done`;
  return [
    keptWords(done, waitingForReview),
    // A cancel lets the entry under way end.
    `${rest}${state === "running" ? `, but for one that may be under way` : ""}.`,
  ].join(" ");
}

/** What a cancel keeps, and how much of that waits for review still. */
function keptWords(done: number, waiting: number): string {
  if (done === 0) return "Nothing is finished yet.";
  const [results, are, wait] =
    done === 1
      ? ["1 finished result", "is", "waits"]
      : [`${count(done)} finished results`, "are", "wait"];
  if (waiting === done)
    return `The ${results} ${are} kept and ${wait} for review.`;
  const still =
    waiting === 0
      ? "none waits for review any more"
      : `${count(waiting)} still ${waiting === 1 ? "waits" : "wait"} for review`;
  return `The ${results} ${are} kept; ${still}.`;
}

/** What the rest of a job comes to at its new price, or null where it asks about none. */
export function newPriceWords({
  newPrice,
}: Pick<JobDetail, "newPrice">): string | null {
  if (newPrice === null) return null;
  return newPrice.leftMicroUsd === null
    ? "Nobody can say what the rest will cost."
    : `The rest comes to about ${usd(newPrice.leftMicroUsd)} at the new price.`;
}

/** What the entries that failed for one reason cost. */
export function failureCost({
  costMicroUsd,
  unpriced,
}: JobDetail["failures"][number]): string {
  if (unpriced > 0) {
    return costMicroUsd === 0
      ? "cost not known"
      : `${usd(costMicroUsd)}, and more at a cost not known`;
  }
  return costMicroUsd === 0 ? "not charged" : usd(costMicroUsd);
}

/** Whether a job is still to move by itself. */
export function isLive({ state }: Pick<JobDetail, "state">): boolean {
  return state === "queued" || state === "running";
}

/** Whether what ran a job stopped part-way, so that it moves no more by itself. */
export function isStalled(
  job: Pick<JobDetail, "state" | "runnerStopped">
): boolean {
  return isLive(job) && job.runnerStopped;
}

/** Whether a job paused for want of room in a budget, which whoever manages the settings can raise. */
export function pausedOnBudget({ pause }: Pick<JobDetail, "pause">): boolean {
  return (
    pause !== null &&
    (pause.code.endsWith("_budget_used_up") ||
      pause.code === "entries_too_long")
  );
}
