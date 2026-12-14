"use client";

/**
 * The one line that explains a choice, shown only right after the author
 * makes it: "As wide as its content." under Fit, once Fit is pressed, until
 * another block is selected. At other times the same words are the choice's
 * tooltip, so the panel stays quiet while every explanation stays reachable.
 *
 * @module choice-line
 */
import * as React from "react";

/**
 * The block the panel is drawing, for a choice line to know when the
 * selection moved on. Lent by the Style tab's sections; a control outside
 * them (Hide on, in Advanced) passes its block itself.
 */
export const ChoiceLineSubject: React.Context<string | undefined> =
  React.createContext<string | undefined>(undefined);

/** A control's explanation line: whether it shows, and the press that shows it. */
export interface ChoiceLine {
  /** Whether the author made this control's choice on the block in view. */
  readonly shown: boolean;
  /** Called as the author makes a choice: its line shows from now on. */
  readonly chose: () => void;
}

/**
 * Whether a control's explanation line shows: from the author's choice
 * until another block is selected. Selecting the block again starts it
 * hidden, as a block first selected does.
 *
 * The block it was chosen on is kept rather than a flag, so a panel that
 * keeps the control mounted across selections (the Style tab redraws its
 * rows in place) still hides the line for another block; and that block is
 * forgotten as soon as another one is drawn, so coming back hides it too.
 *
 * @param subject - the block the control edits, where no section lends it
 */
export function useChoiceLine(subject?: string): ChoiceLine {
  const lent = React.useContext(ChoiceLineSubject);
  // Outside any block (a test, a control drawn alone) the line still shows
  // after a choice: there is no selection to move on.
  const block = subject ?? lent ?? "";
  const [chosenOn, setChosenOn] = React.useState<string | undefined>();
  const [drawnFor, setDrawnFor] = React.useState(block);
  if (drawnFor !== block) {
    // Adjusted while drawing, as React advises for state that follows a
    // prop: no frame shows the old block's line under the new one.
    setDrawnFor(block);
    setChosenOn(undefined);
  }
  const chose = React.useCallback(() => setChosenOn(block), [block]);
  return { shown: chosenOn !== undefined && chosenOn === block, chose };
}
