/**
 * The guided setup's question flow: the questions in their sections, each
 * started on its default, with Continue, Back and Skip to review, and a
 * cancel that leaves nothing behind. It only asks; it writes no file and
 * sends nothing. What happens when a section is answered or the run is
 * cancelled is the caller's, through the hooks.
 */
import {
  firstUnusable,
  progressLine,
  resolveFlow,
  sameAnswer,
} from "./progress";
import type {
  FlowAnswers,
  FlowQuestion,
  FlowSection,
  FlowValue,
  QuestionOutcome,
} from "./types";

/** The exit code of a run the person interrupted (128 + SIGINT). */
export const INTERRUPTED_EXIT_CODE = 130;

/** What a question is asked with. */
export interface AskContext {
  /** The line above it, as "FEATURES · 3/4". */
  progress: string;
  /**
   * The line above it for the answer under the cursor, which can change how
   * many sections follow (Plugin shows two). `progress` when left out.
   */
  progressFor?: (value: FlowValue) => string;
  /** Whether it is the first question shown, which has no Back. */
  first: boolean;
  /**
   * Whether Skip to review is offered. A question asked after an answer
   * rather than in the list (what to do with a folder, or a failed
   * connection) leaves it out: there Tab does nothing.
   */
  skippable?: boolean;
  /** The ids of the shown questions before it, in order. */
  before: readonly string[];
  /** The answers so far, defaults filled in. */
  answers: FlowAnswers;
  /** The answer it starts on: the one given before, or its default. */
  value: FlowValue;
  /** Why its answer can't be used, when the flow brought the person back to it. */
  error?: string;
}

/** Asks one question and says what the person did. */
export type Asker = (
  question: FlowQuestion,
  context: AskContext
) => Promise<QuestionOutcome>;

/** Where a run was cancelled. */
export type CancelPlace =
  | { at: "question"; question: string; section: FlowSection }
  | { at: "review" };

export interface PromptFlowHooks {
  /**
   * Called once for each section the person finishes, by continuing past
   * its last shown question, with the answers so far. Going back into a
   * section and through it again doesn't call it again.
   */
  onSectionAnswered?: (section: FlowSection, answers: FlowAnswers) => void;
  /** Called once when the run is cancelled, before it ends. */
  onCancel?: (place: CancelPlace) => void;
}

export type PromptFlowResult =
  | {
      status: "review";
      /** Every shown question's answer, defaults filled in. */
      answers: Record<string, FlowValue>;
      /** The questions this run showed, in order. */
      shown: FlowQuestion[];
      /** True when the person chose Skip to review. */
      skipped: boolean;
    }
  | { status: "cancelled" };

export interface PromptFlow {
  /**
   * Asks the questions until the person reaches the review (by answering
   * the last one, or with Skip to review) or cancels.
   * `startAt` opens the flow on a question other than the first, keeping
   * the answers in `given` (for coming back from the review). `fixed` holds
   * answers already given another way (flags, a preset): their questions
   * count in the progress and in what the others depend on, but are not
   * asked, going forward or back.
   */
  run(options?: {
    given?: FlowAnswers;
    startAt?: string;
    fixed?: FlowAnswers;
  }): Promise<PromptFlowResult>;
  /**
   * Ends the run as cancelled: calls the cancel hook (once, however often
   * it is called) and sets the interrupted exit code. Writes nothing.
   */
  cancel(place: CancelPlace): { status: "cancelled" };
}

/** Where a run starts: the named question when shown, else the first. */
function startIndex(
  questions: readonly FlowQuestion[],
  given: FlowAnswers,
  startAt: string | undefined
): number {
  const { shown } = resolveFlow(questions, given);
  return Math.max(
    0,
    shown.findIndex(question => question.id === startAt)
  );
}

/**
 * Keeps the answer the person moved away with. An answer left on its
 * default isn't kept, so that default keeps following the answers before
 * it if one of them changes after Back.
 */
function keepAnswer(
  given: Record<string, FlowValue>,
  id: string,
  value: FlowValue,
  defaultValue: FlowValue | undefined
): void {
  if (sameAnswer(value, defaultValue)) delete given[id];
  else given[id] = value;
}

/**
 * Skip to review: the review with every shown answer, defaults filled in,
 * unless a typed answer can't be used; then the question to go back to.
 */
function skipToReview(
  questions: readonly FlowQuestion[],
  given: FlowAnswers
):
  | Extract<PromptFlowResult, { status: "review" }>
  | { status: "fix"; index: number; error: string } {
  const { shown, answers } = resolveFlow(questions, given);
  const unusable = firstUnusable(shown, answers);
  if (unusable) return { status: "fix", ...unusable };
  return { status: "review", answers, shown, skipped: true };
}

export function createPromptFlow(
  questions: readonly FlowQuestion[],
  options: {
    ask: Asker;
    hooks?: PromptFlowHooks;
    /**
     * The answers a new answer puts back on their defaults, given the
     * answers before it (where it runs resets the database, say), so going
     * back and changing one never keeps an answer made for the old one.
     * Answers given another way (`fixed`) are kept.
     */
    reset?: (
      id: string,
      value: FlowValue,
      answers: FlowAnswers
    ) => readonly string[];
  }
): PromptFlow {
  const { ask, hooks = {}, reset } = options;
  const reported = new Set<FlowSection>();
  let cancelled = false;

  const cancel = (place: CancelPlace): { status: "cancelled" } => {
    if (!cancelled) {
      cancelled = true;
      hooks.onCancel?.(place);
    }
    process.exitCode = INTERRUPTED_EXIT_CODE;
    return { status: "cancelled" };
  };

  /** Reports the question's section when this answer finished it, once. */
  const reportIfFinished = (
    question: FlowQuestion,
    index: number,
    given: FlowAnswers
  ) => {
    const { shown, answers } = resolveFlow(questions, given);
    const next = shown[index + 1];
    if (next?.section === question.section || reported.has(question.section)) {
      return;
    }
    reported.add(question.section);
    // Only the questions asked so far: later ones hold defaults nobody chose.
    const sofar = Object.fromEntries(
      shown.slice(0, index + 1).map(q => [q.id, answers[q.id]])
    );
    hooks.onSectionAnswered?.(question.section, sofar);
  };

  /** The context a question is asked with, given the answers so far. */
  const contextFor = (
    question: FlowQuestion,
    index: number,
    resolved: ReturnType<typeof resolveFlow>,
    given: FlowAnswers,
    first: boolean,
    error: string | undefined
  ): AskContext => ({
    progress: progressLine(question, resolved.shown),
    // The header follows the answer under the cursor: Plugin shows two sections.
    progressFor: value =>
      progressLine(
        question,
        resolveFlow(questions, { ...given, [question.id]: value }).shown
      ),
    first,
    before: resolved.shown.slice(0, index).map(q => q.id),
    answers: resolved.answers,
    value: resolved.answers[question.id],
    ...(error ? { error } : {}),
  });

  /**
   * Where a person's answer takes the flow: the review, a cancelled run,
   * or the question to ask next and which way they moved. The answer is
   * kept first, unless the run was cancelled.
   */
  const afterAnswer = (
    outcome: QuestionOutcome,
    question: FlowQuestion,
    index: number,
    given: Record<string, FlowValue>,
    resolved: { answers: FlowAnswers; defaults: Record<string, FlowValue> },
    isFixed: (id: string) => boolean
  ):
    | PromptFlowResult
    | { index: number; backward: boolean; error?: string } => {
    if (outcome.action === "cancel") {
      return cancel({
        at: "question",
        question: question.id,
        section: question.section,
      });
    }
    for (const id of reset?.(question.id, outcome.value, resolved.answers) ??
      []) {
      if (!isFixed(id)) delete given[id];
    }
    keepAnswer(
      given,
      question.id,
      outcome.value,
      resolved.defaults[question.id]
    );
    if (outcome.action === "skip") {
      const skipped = skipToReview(questions, given);
      if (skipped.status === "review") return skipped;
      return { index: skipped.index, backward: false, error: skipped.error };
    }
    if (outcome.action === "back") {
      return { index: Math.max(0, index - 1), backward: true };
    }
    reportIfFinished(question, index, given);
    return { index: index + 1, backward: false };
  };

  /**
   * Passes a question given another way, in the direction the person is
   * moving; going back past the first question asked turns forward again,
   * so Back never leaves the flow.
   */
  const passFixed = (
    question: FlowQuestion,
    index: number,
    given: FlowAnswers,
    backward: boolean,
    asksBefore: boolean
  ): { index: number; backward: boolean } => {
    const goBack = backward && asksBefore;
    if (!goBack) reportIfFinished(question, index, given);
    return { index: index + (goBack ? -1 : 1), backward: goBack };
  };

  const run = async (
    runOptions: {
      given?: FlowAnswers;
      startAt?: string;
      fixed?: FlowAnswers;
    } = {}
  ): Promise<PromptFlowResult> => {
    const fixed = runOptions.fixed ?? {};
    const isFixed = (id: string) => Object.hasOwn(fixed, id);
    const given: Record<string, FlowValue> = {
      ...runOptions.given,
      ...fixed,
    };
    let index = startIndex(questions, given, runOptions.startAt);
    // Which way the person last moved, to pass a fixed question that way.
    let backward = false;
    // Set when Skip to review found an answer that can't be used.
    let error: string | undefined;

    for (;;) {
      const resolved = resolveFlow(questions, given);
      const question = resolved.shown[index];
      if (!question) {
        return {
          status: "review",
          answers: resolved.answers,
          shown: resolved.shown,
          skipped: false,
        };
      }
      const asksBefore = resolved.shown
        .slice(0, index)
        .some(q => !isFixed(q.id));
      if (isFixed(question.id)) {
        ({ index, backward } = passFixed(
          question,
          index,
          given,
          backward,
          asksBefore
        ));
        continue;
      }

      const outcome = await ask(
        question,
        contextFor(question, index, resolved, given, !asksBefore, error)
      );
      const next = afterAnswer(
        outcome,
        question,
        index,
        given,
        resolved,
        isFixed
      );
      if ("status" in next) return next;
      ({ index, backward, error } = next);
    }
  };

  return { run, cancel };
}
