/**
 * What `--yes` may answer. It accepts routine questions only: never a consent to lose data, never
 * an action on the approval page, and, when the CLI acts for an agent, no question at all about a
 * target that is not on the person's own machine. A question `--yes` may not answer is left
 * unanswered: the run changes nothing, says what it needs, and ends with the code that need
 * carries.
 *
 * The run path asks this for each question a run would put; this module only decides.
 *
 * @module cli/render/yes-answers
 * @experimental
 */

/** A question a run puts before it goes on, by what answering it allows. */
export type YesQuestion =
  /** An ordinary confirmation: go on with the run as planned. */
  | "routine"
  /** Consent to delete or overwrite data that exists. */
  | "data-loss"
  /** An action a person takes on the approval page. */
  | "approval";

/** A question, who the CLI acts for, and where the run's target is. */
export interface YesAsked {
  question: YesQuestion;
  /** Whether the CLI acts for an agent rather than the person at it. */
  forAgent: boolean;
  /** Whether the target is on the person's own machine (its development database). */
  onThisMachine: boolean;
}

/** Whether `--yes` answers the question, and what the run needs where it does not. */
export type YesAnswer =
  | { answered: true }
  | {
      answered: false;
      /** What must happen instead, said to the person. */
      needs: string;
      /**
       * The run's exit code: 1 for a data-loss consent, which stays a run that could not go on;
       * 5 while a person's approval is awaited; 2 where a person must allow the run first.
       */
      exitCode: 1 | 2 | 5;
    };

/**
 * Whether `--yes` answers `asked`. The consent and the approval are refused first, whoever asks,
 * so an agent's run on its own machine meets the same refusal a person's does.
 */
export function yesAnswer(asked: YesAsked): YesAnswer {
  if (asked.question === "data-loss") {
    return {
      answered: false,
      needs:
        "consent to lose data, given by the command's own consent flag or answered at a terminal; --yes never gives it",
      exitCode: 1,
    };
  }
  if (asked.question === "approval") {
    return {
      answered: false,
      needs: "a person's action on the approval page; --yes never takes it",
      exitCode: 5,
    };
  }
  if (asked.forAgent && !asked.onThisMachine) {
    return {
      answered: false,
      needs:
        "a person to answer, since an agent's --yes counts only on the person's own machine",
      exitCode: 2,
    };
  }
  return { answered: true };
}
