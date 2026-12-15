"use client";

/**
 * A section of the block panel, as every tab draws it: a fold header with the
 * section's name in bold, how many values are set in it and a dot while it
 * holds any ("Spacing · 2 set"), and the chevron, over the section's
 * controls; sections divided by a line and each folding on its own
 * (`panel-folds`).
 *
 * @module panel-section
 */
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@nextlyhq/ui";
import * as React from "react";

import { SET_HERE_WORDS } from "../glossary/editor-words";

import type { EditableProp } from "./inspector";
import { useTabFolds } from "./panel-folds-context";
import {
  SettingTabContext,
  sectionShown,
  useSettingsMatch,
} from "./settings-filter";
import type { SettingTab } from "./settings-index";

/**
 * A section's header: its name, how many values are set in it, the dot when
 * it holds a value, the chevron.
 *
 * The count is what a closed section says of itself, so an author sees what
 * a section holds without opening it ("Spacing · 2 set"); it stays while the
 * section is open, so the heading reads the same either way. The dot carries
 * "has changes" for a screen reader, so it is never colour alone, and it sits
 * beside the name it qualifies, so it moves no control. The count is drawn
 * for the eye alone: the heading's name stays the section's name and "has
 * changes", which is what a screen reader and every search for the heading
 * know it by.
 */
export function SectionHeading({
  label,
  holdsValues,
  setCount,
}: {
  label: string;
  holdsValues: boolean;
  /**
   * How many of the section's values are set where they are edited, where
   * the section counts them; absent, the heading draws the dot alone.
   */
  setCount?: number;
}): React.JSX.Element {
  return (
    // The panel's own class sets the heading's height and turns the shared
    // chevron to point right while closed and down while open.
    <AccordionTrigger className="nx-style-inspector__section-trigger">
      <span className="nx-style-inspector__section-label">
        {label}
        {holdsValues && setCount !== undefined && setCount > 0 ? (
          <span
            className="nx-style-inspector__section-count"
            aria-hidden="true"
            data-set-count={setCount}
          >
            {SET_HERE_WORDS.sectionCount(setCount)}
          </span>
        ) : null}
        {holdsValues ? (
          <span className="nx-style-inspector__section-dot" data-has-values="">
            <span aria-hidden="true" className="nx-style-inspector__dot" />
            <span className="nx-sr-only">has changes</span>
          </span>
        ) : null}
      </span>
    </AccordionTrigger>
  );
}

/** One section a tab draws: what it is called, and what it holds. */
export interface PanelSection {
  /** What the section is known by in the page: unique in its tab. */
  readonly key: string;
  readonly label: string;
  /** Whether it holds a value for what is being edited. */
  readonly holdsValue: boolean;
  readonly body: React.ReactNode;
}

/**
 * A tab's sections, each folding on its own and remembered by the tab and
 * the section's name.
 *
 * A closed section's controls stay mounted, only hidden: a field commits on
 * blur and some hold a draft, so taking them away with the fold would throw
 * away what an author typed.
 */
export function PanelSections({
  tab,
  sections,
}: {
  tab: string;
  sections: readonly PanelSection[];
}): React.JSX.Element {
  const { open, onOpenChange } = useTabFolds(tab, sections);
  const match = useSettingsMatch();
  return (
    <SettingTabContext.Provider value={tab as SettingTab}>
      <Accordion
        type="multiple"
        value={open}
        onValueChange={onOpenChange}
        className="nx-panel-sections"
      >
        {sections.map(section => (
          <AccordionItem
            key={section.key}
            value={section.key}
            data-section={section.key}
            className="nx-panel-section"
            // A section the filter keeps nothing in is not drawn while it is on.
            hidden={!sectionShown(match, tab, section.key)}
          >
            <SectionHeading
              label={section.label}
              holdsValues={section.holdsValue}
            />
            {/* Kept mounted but hidden while closed: forced present, the
              accordion would otherwise leave a closed section's controls
              on screen and in the Tab order. */}
            <AccordionContent
              forceMount
              hidden={!open.includes(section.key)}
              className="nx-panel-section__body"
            >
              {section.body}
            </AccordionContent>
          </AccordionItem>
        ))}
      </Accordion>
    </SettingTabContext.Provider>
  );
}

/** Whether any of a section's settings is stored on the block. */
export function rowsHoldValue(rows: readonly EditableProp[]): boolean {
  return rows.some(row => row.value !== undefined);
}
