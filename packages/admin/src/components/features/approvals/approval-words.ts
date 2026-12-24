/**
 * What the approval page says of a request, worked out from the request as
 * the server answers it (@experimental). Pure: the page passes the times
 * already written in the site's clock, so every sentence can be tested
 * without a clock, a locale or a render.
 *
 * The words name who asked from the request itself: the agent by its own
 * name, or the person's own command line where no agent asked. A count is
 * written in the form its number takes ("1 post", "3 posts"), and a change in
 * the past tense of its action ("Delete" becomes "deleted").
 */
import type {
  ApprovalCount,
  ApprovalPageView,
  ApprovalUnit,
} from "@admin/services/approvalsApi";

/** Why an approval can’t be taken now, as the server's refusal says. */
export type ApprovalBlocked =
  | { reason: "permission" | "ai-access-off" | "ai-access-locked" }
  /** A refusal the page has no words of its own for: the server's, as-is. */
  | { reason: "other"; message: string };

/** How a result box looks: its edge, surface and icon. */
export type ApprovalResultTone =
  | "done"
  | "refused"
  | "withdrawn"
  | "expired"
  | "warning"
  | "running";

/** The box under a request that says where it stands. */
export interface ApprovalResult {
  tone: ApprovalResultTone;
  title: string;
  lines: string[];
}

/** The times the words name, written in the site's clock: "10:42". */
export interface ApprovalTimes {
  requested: string;
  ends: string;
  decided: string | null;
  withdrawn: string | null;
}

/**
 * The request's times, each written by `at` (the site's clock, as hours and
 * minutes); a time not reached is null.
 *
 * @experimental
 */
export function timesOf(
  view: Pick<
    ApprovalPageView,
    "createdAt" | "expiresAt" | "decidedAt" | "withdrawnAt"
  >,
  at: (iso: string) => string
): ApprovalTimes {
  return {
    requested: at(view.createdAt),
    ends: at(view.expiresAt),
    decided: view.decidedAt === null ? null : at(view.decidedAt),
    withdrawn: view.withdrawnAt === null ? null : at(view.withdrawnAt),
  };
}

/** `text` with its first letter in lower case, for the middle of a sentence. */
function lowerFirst(text: string): string {
  return text.charAt(0).toLowerCase() + text.slice(1);
}

/** `text` with its first letter in upper case, to start a sentence. */
function upperFirst(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** A reason as the middle of a sentence: no capital, no full stop. */
function asClause(text: string): string {
  return lowerFirst(text.trim().replace(/[.\s]+$/, ""));
}

/**
 * Verbs whose past participle the rules below would spell wrong: those that
 * don't end in -ed, and those that double their last letter. An operation
 * names its action in free text, so a verb missing here reads as "stoped"
 * rather than failing; the approvals' own "Withdraw" is one such verb.
 */
const IRREGULAR: Readonly<Record<string, string>> = {
  build: "built",
  cut: "cut",
  drop: "dropped",
  get: "got",
  give: "given",
  make: "made",
  put: "put",
  rebuild: "rebuilt",
  rerun: "rerun",
  resend: "resent",
  reset: "reset",
  rewrite: "rewritten",
  run: "run",
  send: "sent",
  set: "set",
  ship: "shipped",
  stop: "stopped",
  submit: "submitted",
  take: "taken",
  withdraw: "withdrawn",
  write: "written",
};

/** One verb's past participle: "delete" → "deleted", "copy" → "copied". */
function participleOf(verb: string): string {
  const lower = verb.toLowerCase();
  const irregular = IRREGULAR[lower];
  if (irregular !== undefined) return irregular;
  if (lower.endsWith("e")) return `${lower}d`;
  if (/[^aeiou]y$/.test(lower)) return `${lower.slice(0, -1)}ied`;
  return `${lower}ed`;
}

/**
 * An action's words in the past: "Permanently delete" → "permanently
 * deleted", "Move to trash" → "moved to trash". The verb is the first word
 * that isn’t an adverb ending in -ly; the words around it stay as they are.
 *
 * @experimental
 */
export function pastOf(action: string): string {
  const words = action.trim().split(/\s+/);
  const verb = words.findIndex(word => !/ly$/i.test(word));
  if (verb === -1) return lowerFirst(action);
  return words
    .map((word, index) =>
      index === verb ? participleOf(word) : word.toLowerCase()
    )
    .join(" ");
}

/** `count` things in the form the number takes: "1 post", "40 posts". */
function counted(count: number, unit: ApprovalUnit): string {
  return `${count} ${count === 1 ? unit.one : unit.other}`;
}

/** The request's kinds of change, each with its words, or null where one has none. */
function wordedKinds(
  view: ApprovalPageView
): (ApprovalCount & { unit: ApprovalUnit })[] | null {
  const kinds = view.summary.counts;
  if (kinds.length === 0) return null;
  const worded = kinds.filter(
    (kind): kind is ApprovalCount & { unit: ApprovalUnit } => kind.unit !== null
  );
  return worded.length === kinds.length ? worded : null;
}

/** Who asked, as a sentence names them: the agent, or "your command line". */
function askerOf(view: Pick<ApprovalPageView, "agent">): string {
  return view.agent ?? "your command line";
}

/** Who asked, at the start of a sentence. */
function askerAtStart(view: Pick<ApprovalPageView, "agent">): string {
  return upperFirst(askerOf(view));
}

/** What to do for the same change again: ask the agent, or run it again. */
function askAgain(view: Pick<ApprovalPageView, "agent">): string {
  return view.agent === null
    ? "run it again from your command line"
    : `ask ${view.agent} again`;
}

/**
 * The page's heading: who asks, and what. "Build agent wants to permanently
 * delete 40 form submissions".
 *
 * @experimental
 */
export function headingOf(view: ApprovalPageView): string {
  return `${askerAtStart(view)} wants to ${lowerFirst(view.summary.title)}`;
}

/** Where a decision was made, as the page says it: "on phone", "in browser". */
function placeOf(via: string | null): string | null {
  if (via === "phone") return "on phone";
  if (via === "browser") return "in browser";
  return null;
}

/** " on phone at 10:51", or as much of it as is known. */
function whereAndWhen(view: ApprovalPageView, times: ApprovalTimes): string {
  const place = placeOf(view.decidedVia);
  return [place, times.decided === null ? null : `at ${times.decided}`]
    .filter((part): part is string => part !== null)
    .map(part => ` ${part}`)
    .join("");
}

/** "Approved by you on phone at 10:51." */
function approvedBy(view: ApprovalPageView, times: ApprovalTimes): string {
  return `Approved by you${whereAndWhen(view, times)}.`;
}

/** What the run changed, as one sentence: "40 form submissions were deleted." */
function doneSentence(view: ApprovalPageView): string {
  const kinds = wordedKinds(view);
  if (kinds === null) return "It ran.";
  const parts = kinds.map(
    kind =>
      `${counted(kind.count, kind.unit)} ${kind.count === 1 ? "was" : "were"} ${pastOf(kind.action)}`
  );
  return `${upperFirst(parts.join(" and "))}.`;
}

/** What the run is changing: "The 40 form submissions are being deleted now." */
function runningSentence(view: ApprovalPageView): string {
  const kinds = wordedKinds(view);
  if (kinds === null) return "It is running now.";
  const parts = kinds.map(
    kind =>
      `the ${counted(kind.count, kind.unit)} ${kind.count === 1 ? "is" : "are"} being ${pastOf(kind.action)}`
  );
  return `${upperFirst(parts.join(" and "))} now.`;
}

/** Whether an operation's run went on: it ran, or started its background run. */
function wentOn(status: string | undefined): boolean {
  return status === "done" || status === "started";
}

/** One operation of a run that stopped part-way, as its list shows it. */
export interface RanRow {
  /** "Delete 18 form submissions", or the command where its plan gave no count. */
  label: string;
  ran: boolean;
  /** "Deleted", "Ran", or "Not changed". */
  mark: string;
}

/**
 * The code an operation ends with when it stopped where its target had
 * changed since the request was asked. Its writes before that point stay, so
 * the request ends out of date with part of it done.
 */
const STOPPED_AT_CHANGED_TARGET = "OPERATION_STOPPED_AT_CHANGED_TARGET";

/**
 * Each operation of the request, and whether its run went on. One that
 * stopped at a changed target counts as having run part-way: its earlier
 * writes stay.
 */
function whichRan(view: ApprovalPageView): RanRow[] {
  // A run the site stopped in the middle of keeps no result for the operation
  // it was in, which may have written before it stopped: that one is not
  // known, and only those after it are known unchanged.
  const unknownAt = interrupted(view) ? (view.result ?? []).length : -1;
  return view.operations.map((operation, index) => {
    const result = view.result?.[index];
    const stoppedThere = result?.error?.code === STOPPED_AT_CHANGED_TARGET;
    const ran = wentOn(result?.status) || stoppedThere;
    const { summary } = operation;
    const done = summary === null ? "Ran" : upperFirst(pastOf(summary.action));
    return {
      label:
        summary === null
          ? `nextly ${operation.command.join(" ")}`
          : `${summary.action} ${counted(summary.count, summary.unit)}`,
      ran,
      mark: stoppedThere
        ? "Stopped part-way"
        : ran
          ? done
          : index === unknownAt
            ? "Not known"
            : "Not changed",
    };
  });
}

/** The code a run ends with when the site stopped while it was running. */
const RUN_INTERRUPTED = "APPROVAL_RUN_INTERRUPTED";

/** Whether the site stopped while the request's run was in an operation. */
function interrupted(view: ApprovalPageView): boolean {
  return view.errorCode === RUN_INTERRUPTED;
}

/** Whether any of the request's run went on, so some of its changes stay. */
function keptChanges(view: ApprovalPageView): boolean {
  return whichRan(view).some(row => row.ran);
}

/** Why a run stopped, as the end of "then it stopped: …". */
const STOP_REASONS: Readonly<Record<string, string>> = {
  APPROVAL_CALLER_REVOKED: "the sign-in it ran as was revoked",
  APPROVAL_CALLER_SIGNED_OUT: "the sign-in it ran as was signed out",
  APPROVAL_CALLER_DEACTIVATED: "the account it ran for was deactivated",
  APPROVAL_CALLER_GONE: "the sign-in it ran as no longer exists",
};

/** Why the run stopped: the site's reason for its code, else the run's own words. */
function stopReason(view: ApprovalPageView): string {
  const known =
    view.errorCode === null ? undefined : STOP_REASONS[view.errorCode];
  if (known !== undefined) return known;
  const said = [...(view.result ?? [])]
    .reverse()
    .find(result => result.error !== undefined)?.error?.message;
  return said === undefined || said.trim() === ""
    ? "something went wrong"
    : asClause(said);
}

/** Whether the request holds a run that hands a secret over: a new API key. */
function handsOver(view: Pick<ApprovalPageView, "operations">): boolean {
  return view.operations.some(operation => operation.handsOver === true);
}

/**
 * The words for a key's hand-over the site lost: its run stopped after the
 * key may have been made and before the page could show it. The key is never
 * shown again, so the person is pointed at the key to revoke.
 */
function lostHandOverResult(
  view: ApprovalPageView,
  times: ApprovalTimes
): ApprovalResult {
  return {
    tone: "warning",
    title: "The key may have been made",
    lines: [
      "The site stopped before it could show you the key. The key may have been made: check API keys and revoke it.",
      `${approvedBy(view, times)} If you still want a key, ${askAgain(view)}.`,
    ],
  };
}

/**
 * The words the page shows once, beside a key an approved request made: what
 * it is, that it won't be shown again, and where it goes.
 *
 * @experimental
 */
export const HAND_OVER_WORDS = Object.freeze({
  title: "Your new API key",
  warning: "Copy it now. It won’t be shown again.",
  next: "Add it where the agent runs.",
  copy: "Copy the key",
  copied: "Copied",
});

/**
 * Whether a run that ended failed went on past the item that hands a key
 * over: that item's run is saved as done, so its key was made, and the page
 * never showed it, whatever stopped the request after.
 */
function handOverRanOn(view: ApprovalPageView): boolean {
  const handing = new Set(
    view.operations
      .filter(operation => operation.handsOver === true)
      .map(operation => operation.operation)
  );
  return (view.result ?? []).some(
    item =>
      handing.has(item.operation) &&
      (item.status === "done" || item.status === "started")
  );
}

/**
 * The words for a request whose run failed: a key's hand-over the site lost,
 * where the request hands a key over and its run was interrupted or went on
 * past the item that made the key, or else how far the run got.
 */
function failedOrLostResult(
  view: ApprovalPageView,
  times: ApprovalTimes
): ApprovalResult {
  return handsOver(view) && (interrupted(view) || handOverRanOn(view))
    ? lostHandOverResult(view, times)
    : failedResult(view, times);
}

/** The words for a run that stopped part-way, or before anything ran. */
function failedResult(
  view: ApprovalPageView,
  times: ApprovalTimes
): ApprovalResult {
  const told = `${askerAtStart(view)} has been told.`;
  const ran = whichRan(view).filter(operation => operation.ran).length;
  if (interrupted(view)) return interruptedResult(view, times, ran, told);
  const reason = stopReason(view);
  if (ran === 0) {
    return {
      tone: "warning",
      title: "It didn’t run",
      lines: [
        `It didn’t run: ${reason}. Nothing was changed. ${told}`,
        `${approvedBy(view, times)} If you still want this, ${askAgain(view)}.`,
      ],
    };
  }
  const kinds = wordedKinds(view);
  const kind = kinds?.length === 1 ? kinds[0] : null;
  let first: string;
  let rest: string;
  if (kind === null) {
    const total = view.operations.length;
    const left = total - ran;
    first = `${ran} of ${total} steps ran, then it stopped: ${reason}. The other ${left} ${left === 1 ? "wasn’t" : "weren’t"} changed.`;
    rest = "the rest";
  } else {
    // The count of the operations that went on, out of the request's whole.
    const done = view.operations.reduce(
      (sum, operation, index) =>
        wentOn(view.result?.[index]?.status)
          ? sum + (operation.summary?.count ?? 0)
          : sum,
      0
    );
    const left = kind.count - done;
    const past = pastOf(kind.action);
    first = `${done} of ${counted(kind.count, kind.unit)} ${done === 1 ? "was" : "were"} ${past}, then it stopped: ${reason}. The other ${left} ${left === 1 ? "wasn’t" : "weren’t"} changed.`;
    rest = `the rest ${past}`;
  }
  return {
    tone: "warning",
    title: "It stopped part-way",
    lines: [
      `${first} ${told}`,
      `${approvedBy(view, times)} What ran is in the Activity log. If you still want ${rest}, ${askAgain(view)}.`,
    ],
  };
}

/**
 * The words for a run the site stopped in the middle of. The operation it was
 * in may have written before it stopped, so nothing past what is known to have
 * run is said to be unchanged, and the person is sent to the Activity log
 * before asking again.
 */
function interruptedResult(
  view: ApprovalPageView,
  times: ApprovalTimes,
  ran: number,
  told: string
): ApprovalResult {
  const check = `${approvedBy(view, times)} Check the Activity log before you ask again: what ran is recorded there.`;
  const title = "The site stopped before it finished";
  if (ran === 0) {
    return {
      tone: "warning",
      title,
      lines: [
        `It stopped while it was running, so some of it may have been done. ${told}`,
        check,
      ],
    };
  }
  const kinds = wordedKinds(view);
  const kind = kinds?.length === 1 ? kinds[0] : null;
  let first: string;
  if (kind === null) {
    const total = view.operations.length;
    first = `${ran} of ${total} steps ran, then the site stopped before it finished. The rest may or may not have been changed.`;
  } else {
    const done = view.operations.reduce(
      (sum, operation, index) =>
        wentOn(view.result?.[index]?.status)
          ? sum + (operation.summary?.count ?? 0)
          : sum,
      0
    );
    const left = kind.count - done;
    first = `${done} of ${counted(kind.count, kind.unit)} ${done === 1 ? "was" : "were"} ${pastOf(kind.action)}, then the site stopped before it finished. The other ${left} may or may not have been changed.`;
  }
  return { tone: "warning", title, lines: [`${first} ${told}`, check] };
}

/** "You can still say no. Otherwise it ends at 11:42." */
function stillWaits(times: ApprovalTimes): string {
  return `You can still say no. Otherwise it ends at ${times.ends}.`;
}

/**
 * The words for an approval the server refused while the request still
 * waits: what changed since it was asked, and that saying no still works.
 *
 * @experimental
 */
export function blockedResult(
  view: ApprovalPageView,
  blocked: ApprovalBlocked,
  times: ApprovalTimes,
  site: string
): ApprovalResult {
  // A request still waiting can be refused, and ends on its own; one approved
  // whose run never started (refused again on "Start it now") can do neither,
  // so it is told it can't start until what blocks it changes.
  const starting = view.state === "approved";
  const verb = starting ? "started" : "approved";
  const after = starting
    ? "It can’t be started until that changes."
    : stillWaits(times);
  if (blocked.reason === "ai-access-off") {
    return {
      tone: "warning",
      title: "AI access is Off on this site",
      lines: [
        `An owner turned it Off after ${askerOf(view)} asked, so agents’ requests can’t be ${verb} now. Nothing was changed.`,
        `${after} An owner can turn AI access back on in Settings › AI › Access.`,
      ],
    };
  }
  if (blocked.reason === "ai-access-locked") {
    return {
      tone: "warning",
      title: "AI access is off where this site is deployed",
      lines: [
        `So agents’ requests can’t be ${verb}. Nothing was changed. Only the site’s deploy settings can change this.`,
        after,
      ],
    };
  }
  if (blocked.reason === "other") {
    return {
      tone: "warning",
      title: starting
        ? "You can’t start this now"
        : "You can’t approve this now",
      lines: [blocked.message, after],
    };
  }
  const kind = wordedKinds(view)?.[0];
  const what =
    kind === undefined
      ? "do what it asks"
      : `${lowerFirst(kind.action)} ${kind.unit.other}`;
  return {
    tone: "warning",
    title: starting ? "You can’t start this now" : "You can’t approve this now",
    lines: [
      `Your permissions changed after ${askerOf(view)} asked. You can no longer ${what}. Nothing was changed.`,
      `${after} If this looks wrong, ask an owner of ${site}.`,
    ],
  };
}

/**
 * The box for a request that no longer waits, by where it stands; null for
 * one still waiting, which shows its buttons instead. `keyShown` says the
 * key its run made is on screen now, beside the box.
 *
 * @experimental
 */
export function resultOf(
  view: ApprovalPageView,
  times: ApprovalTimes,
  keyShown = false
): ApprovalResult | null {
  const asker = askerAtStart(view);
  switch (view.state) {
    case "waiting":
      return null;
    case "approved":
      // Approved but never taken up: the site stopped between recording the
      // approval and starting its run. Nothing ran, and approving again (the
      // page's "Start it now") resumes it.
      if (!view.running) {
        return {
          tone: "warning",
          title: "It hasn’t started",
          lines: [
            `You approved this${whereAndWhen(view, times)}, but it hasn’t started, so nothing was changed yet.`,
            `Start it now to run it. ${askerAtStart(view)} is still waiting.`,
          ],
        };
      }
      return {
        tone: "running",
        title: "Running",
        lines: [
          `You approved this${whereAndWhen(view, times)}. ${runningSentence(view)}`,
          `You can close this page. It carries on, and ${askerOf(view)} will be told when it’s done.`,
        ],
      };
    case "ran":
      // A long operation's run ends once its background job is queued
      // (`started`), not when the job has made its changes: say it carries on
      // there, rather than that it is done.
      if ((view.result ?? []).some(item => item.status === "started")) {
        return {
          tone: "running",
          title: "Handed to a background job",
          lines: [
            `${runningSentence(view)} It carries on in the background, and ${asker} has been told.`,
            `${approvedBy(view, times)} You can follow it in Jobs; how it ends is in the Activity log.`,
          ],
        };
      }
      return {
        tone: "done",
        title: "Done",
        lines: [
          `${doneSentence(view)} ${asker} has been told and can go on.`,
          `${approvedBy(view, times)} It’s in the Activity log.`,
          // A key is shown once, as the decision is answered; a read later
          // never brings it back.
          ...(handsOver(view) && !keyShown
            ? [
                "The key is shown only once, when you approve. If it wasn’t copied, revoke it in API keys and ask again.",
              ]
            : []),
        ],
      };
    case "failed":
      return failedOrLostResult(view, times);
    case "refused":
      return {
        tone: "refused",
        title: "Not allowed",
        lines: [`Nothing was changed. ${asker} has been told.`],
      };
    case "withdrawn": {
      const when = times.withdrawn === null ? "" : ` at ${times.withdrawn}`;
      return view.agent === null
        ? {
            tone: "withdrawn",
            title: "This request was taken back",
            lines: [
              `It was withdrawn from ${view.machine ?? "your command line"}${when}, before you answered. Nothing was changed. You don’t need to do anything.`,
            ],
          }
        : {
            tone: "withdrawn",
            title: `${view.agent} took this request back`,
            lines: [
              `It withdrew the request${when}, before you answered. Nothing was changed. You don’t need to do anything.`,
            ],
          };
    }
    case "expired":
      return {
        tone: "expired",
        title: "This request has ended",
        lines: [
          `Requests last one hour. Nothing was changed. If you still want this, ${askAgain(view)}.`,
        ],
      };
    case "out of date": {
      const said = [...(view.result ?? [])]
        .reverse()
        .find(result => result.error !== undefined)?.error?.message;
      const what =
        said === undefined || said.trim() === "" ? "" : `: ${asClause(said)}`;
      const next =
        view.agent === null
          ? "Make a new request from your command line."
          : `Ask ${view.agent} to make a new request.`;
      // Part of it may have run before it stopped at a changed target, and
      // what ran stays: saying nothing changed would have it asked for again.
      if (keptChanges(view)) {
        return {
          tone: "warning",
          title: "It stopped where something had changed",
          lines: [
            `Something changed since ${askerOf(view)} asked${what}. It stopped there, and what ran before that stays.${plannedBeforeTheFirst(view)} ${askerAtStart(view)} has been told.`,
            `${approvedBy(view, times)} What ran is in the Activity log. If you still want the rest, ${lowerFirst(next)}`,
          ],
        };
      }
      return {
        tone: "warning",
        title: "This request is out of date",
        lines: [
          `Something changed since ${askerOf(view)} asked${what}. Nothing was changed. ${next}`,
        ],
      };
    }
  }
}

/**
 * What a request of more than one step adds where it stopped part-way at a
 * changed target: every step is checked against the site as it was before the
 * first one ran, so an earlier step that changed what a later one works on is
 * the likely cause. Nothing for a request of one step.
 */
function plannedBeforeTheFirst(view: Pick<ApprovalPageView, "operations">) {
  return view.operations.length > 1
    ? " Every step was planned against the site as it was before the first one ran, so a step that changes what a later one works on stops it at that later step."
    : "";
}

/**
 * The one line added when the person's tap didn’t count because the request
 * was already decided the other way; null when it counted, or agreed.
 *
 * @experimental
 */
export function tapNotUsed(
  tapped: "approve" | "refuse",
  view: ApprovalPageView,
  times: ApprovalTimes
): string | null {
  const when = whereAndWhen(view, times);
  if (tapped === "approve" && view.state === "refused") {
    return `Your Approve wasn’t used. You had already said no${when}.`;
  }
  const approved = ["approved", "ran", "failed", "out of date"];
  if (
    tapped === "refuse" &&
    approved.includes(view.state) &&
    view.decidedAt !== null
  ) {
    return `Your Don’t allow wasn’t used. You had already approved this${when}.`;
  }
  return null;
}

/**
 * Whether a request's words are quietened: it ended without anything
 * changing. One out of date after part of it ran is not, since what ran stays.
 */
export function isDimmed(view: ApprovalPageView): boolean {
  return (
    view.state === "withdrawn" ||
    view.state === "expired" ||
    (view.state === "out of date" && !keptChanges(view))
  );
}

/**
 * The list one tap away under a request: every line of what it would do
 * while it still holds them, or, for a run that stopped part-way, which of
 * its operations ran. Null where there is none: a request that ended keeps no
 * plan, and a run that stopped before anything ran has nothing to mark.
 *
 * @experimental
 */
export function requestListOf(
  view: ApprovalPageView
): { kind: "plan"; lines: string[] } | { kind: "ran"; rows: RanRow[] } | null {
  if (view.state === "failed" || view.state === "out of date") {
    const rows = whichRan(view);
    return rows.some(row => row.ran) ? { kind: "ran", rows } : null;
  }
  const lines = view.operations.flatMap(operation => operation.steps ?? []);
  return lines.length === 0 ? null : { kind: "plan", lines };
}

/**
 * The box under a request: why an approval wasn't taken while it waits, or
 * how it stands once it doesn't; null for one waiting with nothing to say.
 *
 * @experimental
 */
export function boxOf(
  view: ApprovalPageView,
  blocked: ApprovalBlocked | null,
  times: ApprovalTimes,
  site: string,
  keyShown = false
): ApprovalResult | null {
  // An approved request whose restart was refused says why, as one waiting does.
  const stalled = view.state === "approved" && !view.running;
  if (view.state !== "waiting" && !(stalled && blocked !== null)) {
    return resultOf(view, times, keyShown);
  }
  return blocked === null ? null : blockedResult(view, blocked, times, site);
}

/** The environment's mark above the heading: "LIVE" for production. */
export function environmentMark(environment: string): string {
  return environment === "production" ? "LIVE" : environment.toUpperCase();
}

/** "Asked from Sara's MacBook Pro · ends 11:42", or "Ends 11:42". */
export function askedFromLine(
  view: Pick<ApprovalPageView, "machine">,
  times: ApprovalTimes
): string {
  return view.machine === null
    ? `Ends ${times.ends}`
    : `Asked from ${view.machine} · ends ${times.ends}`;
}
