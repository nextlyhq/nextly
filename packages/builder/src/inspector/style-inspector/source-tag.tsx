"use client";

/**
 * The tag beside an inherited value: where it comes from in at most three
 * words ("H1 · site text", "Text style", "Hero", "site default"), with the
 * whole source in its tooltip and its accessible name ("Comes from Site
 * text: Heading 1").
 *
 * One component wherever a field says where its value comes from: the field
 * shell draws it on the label's line, and a field drawing the value in force
 * in its own box draws the same tag there.
 *
 * @module source-tag
 */
import { TooltipProvider } from "@nextlyhq/ui";
import * as React from "react";

import { ChromeTooltip } from "../../shared/chrome-tooltip";

/** A source in the tag's few words and in full. */
export interface SourceTagWords {
  /** At most three words: "H1 · site text". */
  readonly tag: string;
  /** The whole source, said in the tooltip and as the tag's name. */
  readonly full: string;
}

export function SourceTag({ tag, full }: SourceTagWords): React.JSX.Element {
  return (
    <TooltipProvider delayDuration={300}>
      <ChromeTooltip content={full}>
        {/*
         * A note, so its name is the whole source and not the few words
         * shown: a screen reader hears where the value comes from, a sighted
         * author reads the tag and points at it for the rest. Cut with an
         * ellipsis before the label beside it is.
         */}
        <span
          className="nx-style-inspector__source-tag"
          role="note"
          aria-label={full}
          data-source-tag=""
          // Read as the dot's state is, by what marks a field's provenance.
          data-provenance="inherited"
        >
          {tag}
        </span>
      </ChromeTooltip>
    </TooltipProvider>
  );
}
