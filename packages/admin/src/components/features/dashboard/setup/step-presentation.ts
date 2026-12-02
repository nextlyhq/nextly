/**
 * What each setup step is called, what its line says under the name while it
 * is open, and where it leads.
 *
 * Exhaustive over the step kinds core publishes, so a kind added there with no
 * entry here does not compile. The copy lives in the admin because it is UI
 * text pointing at admin routes, which core renders neither of.
 *
 * @module components/features/dashboard/setup/step-presentation
 */

import type { SetupStep, SetupStepKind } from "nextly/config";

import { buildRoute, ROUTES } from "@admin/constants/routes";

export interface StepPresentation {
  label: string;
  /**
   * The hint under the name while the step is open: what it asks, or how far it is ("2 of 5
   * filled in"). A step done or skipped says so instead.
   */
  detail: string;
  /** Where the step is done, when its button is a link; the Singles open a list instead. */
  href?: string;
  /** The button's own words, for an open step. */
  action?: string;
  /** What the hint says once the step is done, where it is not "Done". */
  doneDetail?: string;
}

/** How many of the Singles are filled in, of how many, for the Singles step. */
export function filledIn(step: Extract<SetupStep, { kind: "singles" }>): {
  done: number;
  total: number;
} {
  return {
    done: step.singles.filter(single => single.filledIn).length,
    total: step.singles.length,
  };
}

/** "Settings → Email, with a test send", and why installed plugins need it. */
function emailDetail(step: Extract<SetupStep, { kind: "email" }>): string {
  const base = "Settings → Email, with a test send";
  const reasons = step.neededBy ?? [];
  return reasons.length === 0 ? base : `${base} (${reasons.join("; ")})`;
}

/**
 * Each kind's name on the card: the one place a step's label is written, so a step can be named
 * by its kind alone, as after a change whose step the next read no longer holds.
 */
const STEP_LABELS: { [K in SetupStepKind]: string } = {
  account: "Create your admin account",
  email: "Set up email",
  storage: "Check image storage",
  sample: "Add sample content",
  style: "Pick a style",
  collection: "Create a collection",
  entry: "Add your first entry",
  singles: "Fill in your Singles",
  invite: "Invite your team",
};

/** A kind's label; one a newer server sends that this admin has no words for is "Finish setup". */
export function stepLabel(kind: string): string {
  return Object.hasOwn(STEP_LABELS, kind)
    ? STEP_LABELS[kind as SetupStepKind]
    : "Finish setup";
}

const BY_KIND: {
  [K in SetupStepKind]: (
    step: Extract<SetupStep, { kind: K }>
  ) => Omit<StepPresentation, "label">;
} = {
  // Always done: whoever reads the card made it to sign in.
  account: () => ({ detail: "" }),
  email: step => ({
    detail: emailDetail(step),
    href: ROUTES.EMAIL_SENDING,
    action: "Open email settings",
  }),
  // The check, its failure and the Vercel warning are drawn by the step's own controls
  // (`setup/StorageCheckStep`), so the presentation holds only the words. No folder is named
  // for the project folder: a site may keep its uploads elsewhere (`storage.local.uploadDir`).
  storage: step => ({
    detail: `Images are stored in ${step.storage}`,
  }),
  // The run itself, its outcome and its failures are drawn by the step's own
  // sample-content controls, so the presentation holds only the words.
  sample: step => ({
    detail: "A few example pages and posts",
    ...(step.answer === "loaded" ? { doneDetail: "Loaded" } : {}),
  }),
  // "Later" in place of a button until the style presets exist.
  style: () => ({
    detail: "Comes with the style presets",
  }),
  collection: () => ({
    detail: "Define your first content type",
    href: ROUTES.BUILDER_COLLECTIONS_NEW,
    action: "Create",
  }),
  // A new entry of the first collection the reader may create in, never the
  // collections index: told to add an entry, a reader should land where one is
  // added.
  entry: step => ({
    detail: "Write something to publish",
    ...(step.collection === undefined
      ? {}
      : {
          href: buildRoute(ROUTES.COLLECTION_ENTRY_CREATE, {
            slug: step.collection,
          }),
          action: "Add entry",
        }),
  }),
  singles: step => {
    const { done, total } = filledIn(step);
    return {
      detail: `${done} of ${total} filled in`,
    };
  },
  invite: () => ({
    detail: "Optional",
    href: ROUTES.USERS_CREATE,
    action: "Invite",
  }),
};

/** A step's words and link. */
export function stepPresentation(step: SetupStep): StepPresentation {
  // A server newer than this admin can send a kind it has no words for: drawn
  // as a plain line naming the kind, never a crash that takes the card with it.
  const present = BY_KIND[step.kind] as
    | ((step: SetupStep) => Omit<StepPresentation, "label">)
    | undefined;
  const label = stepLabel(step.kind);
  return present === undefined
    ? { label, detail: step.kind }
    : { label, ...present(step) };
}
