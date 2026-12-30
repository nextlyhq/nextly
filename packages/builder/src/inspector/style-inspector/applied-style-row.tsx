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

/**
 * Where focus goes as the cards close, by where it is then, however they
 * closed. Already somewhere else on purpose (the canvas, in its frame, or a
 * control outside the cards), it is left there. In the cards, or on nothing
 * (the page, once the cards are gone), it goes to "Change", or to the next
 * control drawn after the row where the filter has hidden the row.
 *
 * The cards are the row's own hold on them, never the event's target: the
 * shared popover's Escape asks while the cards are still drawn closing, with
 * an event no element has dispatched, whose target is null.
 */
function closingFocus(
  cards: HTMLElement | null,
  row: HTMLElement | null,
  change: HTMLElement | null
): void {
  if (row === null) return;
  const page = row.ownerDocument;
  const at = page.activeElement;
  const elsewhere =
    at !== null && at !== page.body && cards?.contains(at) !== true;
  if (elsewhere) return;
  if (row.closest("[hidden]") !== null) focusAfter(row);
  else change?.focus();
}

export function AppliedStyleRow({
  name,
  swatch,
  open,
  onOpenChange,
  children,
}: {
  /** The block style the block wears, by its name. */
  readonly name: string;
  /** Its ground as the tiles draw it, for the swatch before its name. */
  readonly swatch: string | undefined;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  /** The block style cards, drawn while "Change" is open. */
  readonly children: React.ReactNode;
}): React.JSX.Element {
  const labelId = React.useId();
  const row = React.useRef<HTMLDivElement>(null);
  const change = React.useRef<HTMLButtonElement>(null);
  // The cards' element, kept once they are gone too: Radix asks for the
  // close focus after they are taken away, the shared Escape before.
  const cards = React.useRef<HTMLDivElement | null>(null);
  const holdCards = React.useCallback((element: HTMLDivElement | null) => {
    if (element !== null) cards.current = element;
  }, []);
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
            ref={change}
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
            ref={holdCards}
            align="end"
            aria-labelledby={labelId}
            className="nx-builder-tokens nx-applied-style__cards"
            onCloseAutoFocus={event => {
              event.preventDefault();
              closingFocus(cards.current, row.current, change.current);
            }}
          >
            {children}
          </BlockPopoverContent>
        </BlockPopupSteps.Provider>
      </Popover>
    </div>
  );
}
