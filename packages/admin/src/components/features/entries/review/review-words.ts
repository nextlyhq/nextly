/**
 * How the editor reads a document's review state: which parts are on screen,
 * and who a part waits for, in words. One reading, so the header, the status
 * line and the side panel say the same thing.
 *
 * @module components/features/entries/review/review-words
 */

import type {
  PartReview,
  ReviewStateAnswer,
  ReviewStep,
  ReviewWaitingFor,
} from "@admin/types/workflows";

import { leadingReviewStep } from "../EntryForm/document-actions";

/**
 * The parts the editor's header acts for, moved together by one step: the
 * language being edited while it waits in a stage, with the shared part where
 * it waits in the same stage, since the same edit moves both. Where the
 * language is live with nothing waiting (or the document is not translated),
 * the shared part, while it waits. Empty where no workflow is attached or
 * nothing waits. A shared part waiting in another stage than the language is
 * moved from the side panel's Review section, which offers each part's steps.
 */
export function partsOnScreen(
  answer: ReviewStateAnswer | undefined,
  language: string | undefined
): PartReview[] {
  if (answer === undefined || !answer.attached) return [];
  const { parts } = answer.review;
  const waiting = (part: PartReview | undefined): part is PartReview =>
    part !== undefined && part.stage !== null;
  const shared = parts.find(part => part.part === null);
  const own =
    language === undefined
      ? undefined
      : parts.find(part => part.part === language);
  if (!waiting(own)) return waiting(shared) ? [shared] : [];
  return waiting(shared) && shared.stage === own.stage ? [own, shared] : [own];
}

/**
 * Whether `step` may be taken on every one of `parts`: a step moving them
 * together is offered only where each of them may take it.
 */
export function takeableOnEvery(
  step: { name: string },
  parts: readonly PartReview[]
): boolean {
  return (
    parts.length > 0 &&
    parts.every(part =>
      part.steps.some(each => each.name === step.name && each.mayTake)
    )
  );
}

/** Who a part waits for, as words; null where it waits for no one. */
export function waitingForWords(
  waitingFor: ReviewWaitingFor | null
): string | null {
  if (waitingFor === null) return null;
  if (waitingFor.kind === "user") return waitingFor.name ?? "the assignee";
  const names = waitingFor.roles.map(role => role.name ?? "a removed role");
  return names.length === 0 ? null : names.join(" or ");
}

/**
 * What changes whenever the document is stored, for the review state to be
 * asked again: a save, a publish or a discard each moves it. The document's
 * version (`_rev`) moves with every store, so a save made within the second
 * of the last one, where a stored time counts in seconds, still moves it.
 */
export function storedStampOf(
  entry:
    | {
        updatedAt?: unknown;
        updated_at?: unknown;
        status?: unknown;
        _isWorkingDraft?: unknown;
        _rev?: unknown;
      }
    | null
    | undefined
): string {
  return JSON.stringify([
    entry?.updatedAt ?? entry?.updated_at ?? null,
    entry?.status ?? null,
    entry?._isWorkingDraft ?? null,
    entry?._rev ?? null,
  ]);
}

/**
 * Who can move a part on from its stage, as a sentence, from whom it waits for: the people who
 * may take its stage's leading step (`part-waits-for` on the server names them), with what that
 * step does. "Sam Okafor can approve it.", "Anyone with the Editors or Publishers role can
 * approve it." Null where it waits for no one.
 */
export function whoCanMoveOn(
  part: Pick<PartReview, "waitingFor" | "steps">
): string | null {
  const waitingFor = part.waitingFor;
  if (waitingFor === null) return null;
  const act = stepWords(leadingReviewStep(part.steps));
  if (waitingFor.kind === "user") {
    return `${waitingFor.name ?? "The assignee"} can ${act}.`;
  }
  // A role removed since names no one a person could ask: it is left out,
  // and where none is left there is no one to name.
  const names = waitingFor.roles.flatMap(role =>
    role.name === null ? [] : [role.name]
  );
  if (names.length === 0) return null;
  return `Anyone with the ${listWithOr(names)} role can ${act}.`;
}

/** What a stage's leading step does, as the end of "… can approve it". */
function stepWords(step: ReviewStep | undefined): string {
  if (step === undefined) return "move it on";
  if (step.kind === "approve") return "approve it";
  if (step.kind === "submit") return "submit it for review";
  return `take “${step.label}”`;
}

/** Names as one list: "A", "A or B", "A, B or C". */
function listWithOr(names: readonly string[]): string {
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} or ${names[names.length - 1]}`;
}
