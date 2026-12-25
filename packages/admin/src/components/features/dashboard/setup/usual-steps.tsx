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

import type { ChecklistOutlineStep } from "@admin/components/shared/checklist";

import { STEP_BUTTON, STEP_GHOST_BUTTON } from "./step-buttons";
import { stepPresentation } from "./step-presentation";

/**
 * The kinds many projects are not offered: storage only where images leave the project's folder or
 * the site runs on Vercel, sample content only where the project has some to load.
 */
const NOT_USUAL: ReadonlySet<SetupStepKind> = new Set(["storage", "sample"]);

/**
 * "Set up email" as a project with one plugin that sends email is told it. Its hint is the one
 * long enough to wrap beside its buttons, so its words and buttons hold their room. The reason is
 * the plugin's own, not known here: these words are never seen, and are as long as a short one.
 */
const EMAIL: SetupStep = {
  kind: "email",
  status: "open",
  neededBy: ["a plugin sends emails"],
};

function emailOutline(): ChecklistOutlineStep {
  const { detail, action } = stepPresentation(EMAIL);
  return {
    hint: detail,
    actions: (
      <>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className={STEP_BUTTON}
        >
          {action}
        </Button>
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
  SETUP_STEP_KINDS.filter(kind => !NOT_USUAL.has(kind)).map(kind =>
    kind === "email" ? emailOutline() : {}
  );
