"use client";

/**
 * The tag beside an inherited value: where it comes from in at most three
 * words after "from" ("from site", "from Text style", "from Hero style",
 * "from Desktop"), with the whole source in its tooltip and its accessible
 * name ("Comes from Default text: Heading 1").
 *
 * One component wherever a field says where its value comes from. A field
 * that shows the value in force in a box of its own (a number, a list, a
 * colour, a font) draws the tag there, after the value: "Inter from site".
 * The field shell also draws it on the label's line, where it names the
 * field for assistive technology, and where it is seen only for a control
 * with no box to hold it (a group of icons or choices).
 *
 * @module source-tag
 */
import { TooltipProvider } from "@nextlyhq/ui";
import * as React from "react";

import { SET_HERE_WORDS } from "../../glossary/editor-words";
import { ChromeTooltip } from "../../shared/chrome-tooltip";

import { InheritedTag } from "./inherited-value";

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
 * marks, while the field holds no value of its own. Hidden from assistive
 * technology, which hears the source in the field's name from the label's
 * own tag; the label's is drawn out of sight while this one shows
 * (`field-rows.css`).
 */
export function InFieldTag({
  words,
  held,
  afterPlaceholder = false,
}: {
  words: SourceTagWords | undefined;
  /** Whether it only holds its place, the field having a value now. */
  held: boolean;
  /**
   * Whether the value it marks is the input's placeholder, so the tag goes
   * out of sight with it once something is typed (`field-rows.css`).
   */
  afterPlaceholder?: boolean;
}): React.JSX.Element | null {
  if (words === undefined) return null;
  return (
    <span
      className="nx-style-inspector__in-field-tag"
      aria-hidden="true"
      data-held={held ? "" : undefined}
      data-after-placeholder={afterPlaceholder ? "" : undefined}
    >
      <SourceTag {...words} />
    </span>
  );
}

/**
 * The tag after a typed field that shows the value in force as its
 * placeholder, from what the field shell says reaches the field: nothing
 * while the field holds a value of its own, or while its row offers a jump
 * to the source instead, and out of sight while something is typed.
 */
export function InFieldSource(): React.JSX.Element | null {
  return (
    <InFieldTag
      words={React.useContext(InheritedTag)}
      held={false}
      afterPlaceholder
    />
  );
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
      <InFieldTag words={words} held={false} />
    </span>
  );
}
