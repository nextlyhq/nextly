/**
 * The steps the setup card is drawn with before its answer arrives: a guess at a project's usual
 * steps, laid out by the checklist's own lines, so the card stands as tall as the checklist it
 * becomes and the cards under it stay where they are.
 *
 * Used on a device's first visit only: after that a card loads at the height it last had.
 *
 * @module components/features/dashboard/setup/usual-steps
 */

import { Button } from "@nextlyhq/ui";
import {
  SETUP_STEP_KINDS,
  type SetupStep,
  type SetupStepKind,
} from "nextly/config";
import type { ReactNode } from "react";

import type { ChecklistOutlineStep } from "@admin/components/shared/checklist";

import { STEP_BUTTON, STEP_GHOST_BUTTON, STEP_LATER } from "./step-buttons";
import { stepPresentation } from "./step-presentation";

/**
 * The kinds many projects are not offered: storage only where images leave the project's folder or
 * the site runs on Vercel, sample content only where the project has some to load.
 */
const NOT_USUAL: ReadonlySet<SetupStepKind> = new Set(["storage", "sample"]);

/**
 * The steps whose hint can wrap beside what stands at its right, so their words and buttons hold
 * their room: "Set up email" as a project with one plugin that sends email is told it, and "Pick a
 * style", on a phone. The email reason is the plugin's own, not known here: these words are never
 * seen, and are as long as a short one.
 */
const WRAPPING: Partial<
  Record<
    SetupStepKind,
    { step: SetupStep; action: (label?: string) => ReactNode }
  >
> = {
  email: {
    step: {
      kind: "email",
      status: "open",
      neededBy: ["a plugin sends emails"],
    },
    action: label => (
      <Button type="button" variant="outline" size="sm" className={STEP_BUTTON}>
        {label}
      </Button>
    ),
  },
  style: {
    step: { kind: "style", status: "open", later: true },
    action: () => <span className={STEP_LATER}>Later</span>,
  },
};

/** What the outline of a step of `kind` holds room for: nothing where its hint is one line. */
function outlineOf(kind: SetupStepKind): ChecklistOutlineStep {
  const wrapping = WRAPPING[kind];
  if (wrapping === undefined) return {};
  const { detail, action } = stepPresentation(wrapping.step);
  return {
    hint: detail,
    actions: (
      <>
        {wrapping.action(action)}
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className={STEP_GHOST_BUTTON}
        >
          Skip
        </Button>
      </>
    ),
  };
}

/** One entry for each step a project is usually offered, in the card's order. */
export const USUAL_SETUP_STEPS: readonly ChecklistOutlineStep[] =
  SETUP_STEP_KINDS.filter(kind => !NOT_USUAL.has(kind)).map(outlineOf);
