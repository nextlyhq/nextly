"use client";

/**
 * The tag beside an inherited value: where it comes from in at most three
 * words after "from" ("from site", "from Text style", "from Hero style",
 * "from Desktop"), with the whole source in its tooltip and its accessible
 * name ("Comes from Default text: Heading 1").
 *
 * One component wherever a field says where its value comes from. A field
 * whose box shows the value alone (a list, a font, a short plain number)
 * draws the tag there, after the value: "Inter from site". The field shell
 * also draws it with the label, where it names the field for assistive
 * technology, and where it is seen for every other control: a number with
 * its unit, a colour beside its swatch, a group of icons or choices.
 *
 * @module source-tag
 */
import { TooltipProvider } from "@nextlyhq/ui";
import * as React from "react";

import { SET_HERE_WORDS } from "../../glossary/editor-words";
import { ChromeTooltip } from "../../shared/chrome-tooltip";
import { OWN_TOOLTIP } from "../css-hint";

import { InheritedTag, InheritedValue } from "./inherited-value";

/** A source in the tag's few words and in full. */
export interface SourceTagWords {
  /** At most three words: "site", "Hero style". */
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
          // Its own tooltip, so the setting's does not open with it and
          // close it.
          {...{ [OWN_TOOLTIP]: "" }}
        >
          {/* Said as where the value comes from, so the words read as a
              source and never as a value or a setting's name. */}
          {SET_HERE_WORDS.from(tag)}
        </span>
      </ChromeTooltip>
    </TooltipProvider>
  );
}

/**
 * The source tag of the value in force, in a field's box after the value it
 * marks. Hidden from assistive technology, which hears the source in the
 * field's name from the label's own tag; the label's is drawn out of sight
 * while this one shows (`field-rows.css`).
 */
function InFieldTag(words: SourceTagWords): React.JSX.Element {
  return (
    <span className="nx-style-inspector__in-field-tag" aria-hidden="true">
      <SourceTag {...words} />
    </span>
  );
}

/**
 * The most characters a typed field's value has while its source follows it
 * in the box ("1.5 from Body", "Auto from site"): with a longer one
 * ("16 → 20 px") the box has no room for the source at the panel's default
 * width. The room `field-rows.css` gives the value is this many characters.
 */
const SHORT_VALUE = 5;

/**
 * The tag after a typed field that shows the value in force as its
 * placeholder: only where that value is short, the box then having room for
 * both. Nothing otherwise, nor while the field holds a value of its own or
 * its row offers a jump to the source instead; the label says the source
 * wherever this does not. Drawn only where the box holds the value alone: a
 * field showing a unit beside it leaves the source to its label.
 */
export function InFieldSource(): React.JSX.Element | null {
  const words = React.useContext(InheritedTag);
  const value = React.useContext(InheritedValue);
  if (words === undefined || value === undefined) return null;
  return value.length > SHORT_VALUE ? null : <InFieldTag {...words} />;
}

/**
 * A list's shown value with its source after it, held together so the
 * list's chevron stays at the box's end: "Regular from Body ⌄". The value
 * alone, unwrapped, where no source is shown, so a list holding its own
 * value is drawn as it always was.
 */
export function ValueWithSource({
  children,
}: {
  children: React.ReactNode;
}): React.ReactNode {
  const words = React.useContext(InheritedTag);
  if (words === undefined) return children;
  return (
    <span className="nx-style-inspector__with-source">
      {children}
      <InFieldTag {...words} />
    </span>
  );
}
