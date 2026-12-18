/**
 * What the shell shows in place of the editor where it is given less width
 * than the editor needs: the reason, and the way out, as one unit with the
 * handler that makes it work.
 *
 * @module narrow-notice
 */
import { cn } from "@nextlyhq/ui/utils";
import * as React from "react";

import { BUILDER_CHROME_CLASS, MIN_SHELL_WIDTH } from "../shell-state";

import type { BuilderShellProps } from "./shell-props";
import { DEFAULT_EXIT_LABEL } from "./shell-top-bar";

const BUTTON_CLASS =
  "border-[color:var(--nx-builder-border)] focus-visible:ring-ring rounded-md border px-3 py-1.5 text-sm font-medium focus-visible:ring-2 focus-visible:outline-none";

const SENTENCE_CLASS =
  "text-[color:var(--nx-builder-text-muted)] max-w-sm text-sm";

export function NarrowNotice({
  onExit,
  exitLabel,
  readOnly,
  narrowAlternative,
}: Pick<BuilderShellProps, "onExit" | "exitLabel" | "narrowAlternative"> & {
  /** A document the person may only read, which they read rather than edit. */
  readOnly: boolean;
}): React.JSX.Element {
  return (
    <div
      // No caller `className` here: the wrapper above owns the host's
      // positioning, and repeating it would apply a grid area or a border
      // twice.
      className={cn(
        BUILDER_CHROME_CLASS,
        "flex h-full w-full flex-col items-center justify-center gap-3 p-6 text-center"
      )}
    >
      {/*
       * Worded as WIDTH rather than as a screen, because the shell measures
       * the space it was given. An editor embedded in a narrow column on a
       * large display is the case that named the wrong cause: the author's
       * screen is fine and widening it changes nothing.
       */}
      <p className="text-sm font-medium">The page editor needs more width</p>
      {/*
       * The escape sentence and the button below it are ONE UNIT with the
       * handler: all three present, or all three absent.
       *
       * Keeping the copy while dropping the control would instruct the author
       * to go somewhere and then offer nothing to get there — and keeping a
       * button with no handler is worse, because it looks operable. A host
       * that supplies no `onExit` has no destination to offer, and an embedded
       * one needs none: the author is already inside the surrounding form and
       * can scroll to the rest of it.
       */}
      {onExit ? (
        <>
          <p className={SENTENCE_CLASS}>
            The editor needs at least {MIN_SHELL_WIDTH}px of width. In a
            narrower space you can still {readOnly ? "read" : "edit"} this
            page&apos;s content from the admin.
          </p>
          <div className="flex flex-wrap items-center justify-center gap-2">
            {/* Where the host offers one, the document's own screen, which
                fits any width: first, as the way to go on reading it. */}
            {narrowAlternative === undefined ? null : (
              <button
                type="button"
                onClick={narrowAlternative.open}
                className={BUTTON_CLASS}
              >
                {narrowAlternative.label}
              </button>
            )}
            <button type="button" onClick={onExit} className={BUTTON_CLASS}>
              {/* The same words as the top bar's arrow, so the two ways out
                  say the same place. */}
              {exitLabel ?? DEFAULT_EXIT_LABEL}
            </button>
          </div>
        </>
      ) : (
        <p className={SENTENCE_CLASS}>
          The editor needs at least {MIN_SHELL_WIDTH}px of width.
        </p>
      )}
    </div>
  );
}
