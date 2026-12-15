"use client";

/**
 * A Design tab's usage filter: "All", "Unused" and "Used on this page" as
 * pills, one for the Colors and the Styles tab.
 *
 * @module usage-filter
 */
import * as React from "react";

import { USAGE_FILTER_WORDS, type UsageFilter } from "../../glossary/words";

/** The choices, in the order they are offered. */
const CHOICES = Object.keys(USAGE_FILTER_WORDS) as UsageFilter[];

/** The pills, a radio group the arrow keys move through. */
export function UsageFilterPills({
  label,
  value,
  onChange,
  countOf,
}: {
  /** What the group is called: "Show colors". */
  label: string;
  value: UsageFilter;
  onChange: (value: UsageFilter) => void;
  /** How many rows a choice lists, said after it; none while not certain. */
  countOf?: (choice: UsageFilter) => number | undefined;
}): React.JSX.Element {
  const buttons = React.useRef(new Map<UsageFilter, HTMLButtonElement>());
  const move = (by: -1 | 1): void => {
    const at = CHOICES.indexOf(value);
    const next = CHOICES[(at + by + CHOICES.length) % CHOICES.length];
    if (next === undefined) return;
    onChange(next);
    buttons.current.get(next)?.focus();
  };
  return (
    <div
      className="nx-usage-filter__choices"
      role="radiogroup"
      aria-label={label}
      onKeyDown={event => {
        const by = arrowStep(event.key);
        if (by === undefined) return;
        event.preventDefault();
        move(by);
      }}
    >
      {CHOICES.map(choice => (
        <button
          key={choice}
          ref={button => {
            if (button === null) buttons.current.delete(choice);
            else buttons.current.set(choice, button);
          }}
          type="button"
          role="radio"
          className="nx-usage-filter__choice"
          aria-checked={choice === value}
          // One stop in the tab order, on the choice made.
          tabIndex={choice === value ? 0 : -1}
          onClick={() => onChange(choice)}
        >
          {USAGE_FILTER_WORDS[choice]}
          <FilterCount count={countOf?.(choice)} />
        </button>
      ))}
    </div>
  );
}

/** How many rows a filter lists, after its word; nothing while not certain. */
export function FilterCount({
  count,
}: {
  count: number | undefined;
}): React.JSX.Element | null {
  if (count === undefined) return null;
  // The space stands outside the number, so a choice's name keeps it and is
  // heard as "Unused 2".
  return (
    <>
      {" "}
      <span className="nx-usage-filter__count">{count}</span>
    </>
  );
}

/** Which way an arrow key moves through the choices, or none. */
function arrowStep(key: string): -1 | 1 | undefined {
  if (key === "ArrowRight" || key === "ArrowDown") return 1;
  return key === "ArrowLeft" || key === "ArrowUp" ? -1 : undefined;
}
