/**
 * WHICH setup steps exist, and what one can say, as a vocabulary anything may
 * name.
 *
 * Its own module, importing nothing, because the admin draws a tile for each
 * kind and must name them, while the code that ANSWERS a step reaches the
 * database. One module would drag that whole graph into every consumer of the
 * names.
 *
 * @module domains/widgets/setup-steps
 * @experimental The setup card is new, and these shapes may change before it settles.
 */

/**
 * The kinds of step, in the order the card offers them: the six a new project
 * is walked through, then the content steps where they apply.
 */
export const SETUP_STEP_KINDS = [
  "account",
  "email",
  "storage",
  "sample",
  "style",
  "invite",
  "collection",
  "entry",
  "singles",
] as const;
export type SetupStepKind = (typeof SETUP_STEP_KINDS)[number];

/**
 * The kinds a reader may skip: every kind but the account, which a reader of
 * the card has already made. Published so the card offers Skip on exactly the
 * steps the host honours one on.
 */
export const SETUP_SKIPPABLE_KINDS = [
  "email",
  "storage",
  "sample",
  "style",
  "invite",
  "collection",
  "entry",
  "singles",
] as const satisfies readonly SetupStepKind[];
export type SkippableSetupStepKind = (typeof SETUP_SKIPPABLE_KINDS)[number];

/** The same list, read as step kinds, for asking it of any kind. */
const SKIPPABLE: readonly string[] = SETUP_SKIPPABLE_KINDS;

/** Whether a reader may skip a step of `kind`. */
export function isSkippableKind(kind: string): kind is SkippableSetupStepKind {
  return SKIPPABLE.includes(kind);
}

/**
 * What a step can say. A step whose check could not be made is never one of
 * these: the whole answer is then not known (`SetupAnswer`), so no step is
 * drawn as waiting on a guess.
 */
export type SetupStepStatus = "open" | "done" | "skipped";

/** One Single in the Singles step, and whether it has been saved since it was made. */
export interface SetupSingle {
  slug: string;
  filledIn: boolean;
}

/**
 * A sample-content load the site has started and nobody has seen through: kept
 * for the whole site (`database/seeders/sample-content`), so every tab, session
 * and person reads the same one.
 *
 * - `unfinished`: started, and has reported neither success nor failure. It is
 *   never taken as ended, however long ago it started, since it may still be
 *   running, and no other load starts while it stands.
 * - `failed`: the load failed, with what failed. Another load starts only once
 *   a person confirms it, as some of the content may already be there.
 * - `unrecorded`: the content loaded, but recording that failed. `run` names
 *   the load, which recording on its own takes, without loading again.
 */
export type SampleRun =
  | { state: "unfinished"; startedAt: string }
  | { state: "failed"; startedAt: string; failure: string }
  | { state: "unrecorded"; startedAt: string; run: string };

/**
 * "Start with sample content", as the host answers it. Open with a `run` while
 * a load the site started stands unanswered; open with `unreadable` where the
 * site's answer could not be read but the site holds no entry, so the card
 * offers no load and shows "Add your first entry" beside it.
 */
export interface SampleSetupStep {
  kind: "sample";
  status: SetupStepStatus;
  run?: SampleRun;
  unreadable?: true;
  /** Once answered: whether someone loaded it or declined it. */
  answer?: "loaded" | "declined";
}

/**
 * "Set up email": done once the default provider is on and a test send from it was
 * accepted. `neededBy` holds, in the plugins' order, the reason each
 * installed plugin that sends email gives ("your forms need it").
 */
export interface EmailSetupStep {
  kind: "email";
  status: SetupStepStatus;
  neededBy?: string[];
}

/**
 * "Check image storage": the storage images go to, by its own name, and
 * whether a test write through it has succeeded since it became the storage.
 * `lostOnDeploy` where the site runs on Vercel and keeps images in the
 * project's folder: they go with every deploy, and no check can fix that.
 */
export interface StorageSetupStep {
  kind: "storage";
  status: SetupStepStatus;
  storage: string;
  lostOnDeploy?: true;
}

/**
 * "Pick a style": `later` while there is no style to pick, when it is drawn
 * but not counted.
 */
export interface StyleSetupStep {
  kind: "style";
  status: SetupStepStatus;
  later?: true;
}

/** One step, as the host answers it: copy and links are the admin's. */
export type SetupStep =
  | { kind: "account"; status: SetupStepStatus }
  | EmailSetupStep
  | StorageSetupStep
  | SampleSetupStep
  | StyleSetupStep
  | { kind: "collection"; status: SetupStepStatus }
  | {
      kind: "entry";
      status: SetupStepStatus;
      /**
       * While the step is open: the first collection the reader may create an
       * entry in, which the step opens a new entry of.
       */
      collection?: string;
    }
  | {
      kind: "singles";
      status: SetupStepStatus;
      /** Every Single the reader may edit, in the registry's order. */
      singles: SetupSingle[];
    }
  | { kind: "invite"; status: SetupStepStatus };

/**
 * Every step offered to this reader and how far through them they are, or
 * "not known" as a whole when a registry could not be listed or a check
 * failed or ran out of time.
 */
export type SetupAnswer =
  | { known: false }
  | {
      known: true;
      steps: SetupStep[];
      /** Counted steps done: the N of "N of M done". */
      done: number;
      /**
       * Counted steps not skipped: the M of "N of M done". A skipped step
       * leaves the total, so a count never reads as finished over a step
       * nobody did.
       */
      total: number;
      /** Counted steps skipped: the K of "· K skipped". */
      skipped: number;
    };

/** What the setup card's `load` answers. */
export interface SetupCardData {
  setup: SetupAnswer;
  /** Whether this reader collapsed the card to its one-line bar. */
  collapsed: boolean;
  /**
   * Whether every step offered is done or skipped. The card says "You're all
   * set" this once: the host has recorded it, so the next load leaves the card
   * out.
   */
  allSet: boolean;
}

/** Whether a step is finished with: done or skipped, so nothing is left to do on it. */
export function stepFinished(step: Pick<SetupStep, "status">): boolean {
  return step.status === "done" || step.status === "skipped";
}

/** Whether a step is counted in "N of M done": all but one that waits for something later. */
export function stepCounted(step: SetupStep): boolean {
  return !(step.kind === "style" && step.later === true);
}

/**
 * A known answer over `steps`, counted: of the counted steps, those done, and
 * those not skipped as the total, so a skipped step leaves the total.
 */
export function talliedSetup(steps: SetupStep[]): SetupAnswer {
  const counted = steps.filter(stepCounted);
  const skipped = counted.filter(step => step.status === "skipped").length;
  return {
    known: true,
    steps,
    done: counted.filter(step => step.status === "done").length,
    total: counted.length - skipped,
    skipped,
  };
}

/** What only the project's sample-content route can say of this reader. */
export interface SampleRoute {
  /**
   * Whether the route refuses this reader the load, or the project ships no
   * sample content at all. Only the admin can ask it, so the host, which
   * cannot, answers `false`.
   */
  sampleRefused: boolean;
}

/**
 * The steps the setup card draws, counted: `answer` less an open sample step
 * where the project's route refuses this reader. A sample step already
 * answered stays, as someone on the site loaded or declined it, and so does
 * one holding a load nobody has seen through, or whose answer could not be
 * read: the route's refusal withholds only the offer, never a run's state nor
 * a step it cannot vouch for, which stays on the card and holds setup open.
 *
 * ONE function for the admin's "N of M done" and the host's "You're all set"
 * (`setupAllSet`), so a step the card leaves out never holds the card open,
 * and a step it draws is never passed over.
 */
export function drawnSetup(
  answer: SetupAnswer,
  { sampleRefused }: SampleRoute
): SetupAnswer {
  if (!answer.known || !sampleRefused) return answer;
  return talliedSetup(
    answer.steps.filter(
      step =>
        !(
          step.kind === "sample" &&
          step.status === "open" &&
          step.run === undefined &&
          step.unreadable !== true
        )
    )
  );
}

/**
 * Whether every step drawn is done or skipped: what "You're all set" says.
 * Never while setup is not known.
 */
export function setupAllSet(drawn: SetupAnswer): boolean {
  return drawn.known && drawn.done === drawn.total;
}
