"use client";

/**
 * The Style tab's one row about the block style a block wears, under the
 * editing bar: "Applied style: <name> · Change". "Change" opens the block
 * style cards beside it, so their previews are one click away rather than
 * always taking the top of the tab; what a card does when chosen is the
 * cards' own (`look-tiles-view`). The cards edit the block, so they keep the
 * rules every such popup keeps (`block-popover`): a choice applies as it is
 * made, and one undo takes back what was chosen while they were open. That
 * one undo is the cards' own: they join their choices as they make them, and
 * the popup is given no history to join, since it would join every step made
 * while it was open, another command's included.
 *
 * @module applied-style-row
 */

import { Popover, PopoverTrigger } from "@nextlyhq/ui";
import * as React from "react";

import { PANEL_TOP_WORDS } from "../../glossary/editor-words";
import {
  BlockPopoverContent,
  BlockPopupSteps,
} from "../../popups/block-popover";

/**
 * Where focus goes as the cards close: back to "Change" where the person
 * closed them (Escape, a press outside, a choice); left where it is where
 * they closed by themselves (another block selected on the canvas, whose
 * frame holds the focus the click put there); or on to the next control
 * where the filter hid the row, "Change" with it.
 */
export type CardsCloseFocus = "change" | "stay" | "next";

/** What takes focus in the panel, as Tab reaches it. */
const FOCUSABLE =
  "button:not([disabled]), input:not([type=hidden]):not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex='-1'])";

/**
 * Focus the first control drawn after `row` in its panel, or the panel's
 * chosen tab where none is: the row is hidden, so focus never stays in it.
 */
function focusAfter(row: HTMLElement | null): void {
  const panel = row?.closest<HTMLElement>(".nx-inspector");
  if (
    row === null ||
    row === undefined ||
    panel === null ||
    panel === undefined
  ) {
    return;
  }
  const next = [...panel.querySelectorAll<HTMLElement>(FOCUSABLE)].find(
    each =>
      !row.contains(each) &&
      each.closest("[hidden]") === null &&
      (row.compareDocumentPosition(each) & Node.DOCUMENT_POSITION_FOLLOWING) !==
        0
  );
  (
    next ??
    panel.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')
  )?.focus();
}

export function AppliedStyleRow({
  name,
  swatch,
  open,
  onOpenChange,
  closeFocus,
  children,
}: {
  /** The block style the block wears, by its name. */
  readonly name: string;
  /** Its ground as the tiles draw it, for the swatch before its name. */
  readonly swatch: string | undefined;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  /** Asked as the cards close, where focus goes then. */
  readonly closeFocus: () => CardsCloseFocus;
  /** The block style cards, drawn while "Change" is open. */
  readonly children: React.ReactNode;
}): React.JSX.Element {
  const labelId = React.useId();
  const row = React.useRef<HTMLDivElement>(null);
  return (
    <div ref={row} className="nx-applied-style" data-applied-style="">
      <span id={labelId} className="nx-applied-style__label">
        {PANEL_TOP_WORDS.appliedStyle}
      </span>
      {/* A mark of the style beside its name, not a word to read. */}
      <span
        className="nx-applied-style__swatch"
        aria-hidden="true"
        style={swatch === undefined ? undefined : { backgroundColor: swatch }}
      />
      <span className="nx-applied-style__name" title={name}>
        {name}
      </span>
      <Popover open={open} onOpenChange={onOpenChange}>
        <PopoverTrigger asChild>
          <button
            type="button"
            className="nx-applied-style__change"
            // "Change" alone says nothing of what it changes, so its name
            // carries the row's label and the style worn, its own word first:
            // "Change applied style: Hero".
            aria-label={PANEL_TOP_WORDS.changeApplied(name)}
            aria-haspopup="dialog"
          >
            {PANEL_TOP_WORDS.change}
          </button>
        </PopoverTrigger>
        {/* The cards join their own choices; the popup joins nothing. */}
        <BlockPopupSteps.Provider value={undefined}>
          <BlockPopoverContent
            align="end"
            aria-labelledby={labelId}
            className="nx-builder-tokens nx-applied-style__cards"
            onCloseAutoFocus={event => {
              const to = closeFocus();
              if (to === "change") return;
              event.preventDefault();
              if (to === "next") focusAfter(row.current);
            }}
          >
            {children}
          </BlockPopoverContent>
        </BlockPopupSteps.Provider>
      </Popover>
    </div>
  );
}
