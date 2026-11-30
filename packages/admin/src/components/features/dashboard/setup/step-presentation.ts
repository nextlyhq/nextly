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

const BY_KIND: {
  [K in SetupStepKind]: (
    step: Extract<SetupStep, { kind: K }>
  ) => StepPresentation;
} = {
  // Always done: whoever reads the card made it to sign in.
  account: () => ({ label: "Create your admin account", detail: "" }),
  email: step => ({
    label: "Set up email",
    detail: emailDetail(step),
    href: ROUTES.EMAIL_SENDING,
    action: "Open email settings",
  }),
  // The check, its failure and the Vercel warning are drawn by the step's own controls
  // (`setup/StorageCheckStep`), so the presentation holds only the words.
  storage: step => ({
    label: "Check image storage",
    detail: step.lostOnDeploy
      ? `Images are stored in ${step.storage} (public/uploads)`
      : `Images are stored in ${step.storage}`,
  }),
  // The run itself, its outcome and its failures are drawn by the step's own
  // sample-content controls, so the presentation holds only the words.
  sample: step => ({
    label: "Add sample content",
    detail: "A few example pages and posts",
    ...(step.answer === "loaded" ? { doneDetail: "Loaded" } : {}),
  }),
  // "Later" in place of a button until the style presets exist.
  style: () => ({
    label: "Pick a style",
    detail: "Comes with the style presets",
  }),
  collection: () => ({
    label: "Create a collection",
    detail: "Define your first content type",
    href: ROUTES.BUILDER_COLLECTIONS_NEW,
    action: "Create",
  }),
  // A new entry of the first collection the reader may create in, never the
  // collections index: told to add an entry, a reader should land where one is
  // added.
  entry: step => ({
    label: "Add your first entry",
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
      label: "Fill in your Singles",
      detail: `${done} of ${total} filled in`,
    };
  },
  invite: () => ({
    label: "Invite your team",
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
    | ((step: SetupStep) => StepPresentation)
    | undefined;
  return present === undefined
    ? { label: "Finish setup", detail: step.kind }
    : present(step);
}
