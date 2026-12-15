"use client";

/**
 * The Colours tab's usage filter: "All", "Unused" and "Used on this page",
 * as pills above the colour list, "All" by default.
 *
 * "Unused" lists only what the site's count has shown unused, and says
 * "Still checking" while the count is not whole rather than guess; "Used on
 * this page" lists what the open page and its components use, as the host
 * reads them from the editor's document, so it follows unsaved edits.
 *
 * @module colour-usage-filter
 */
import { tokenIdentity, type SiteTokenSet } from "@nextlyhq/blocks-engine";
import * as React from "react";

import { USAGE_COUNT_WORDS, type UsageFilter } from "../../glossary/words";

import type { VariableEntry, VariableGroup } from "./tokens-studio";
import { UsageFilterPills } from "./usage-filter";
import { keptByUsage } from "./usage-filter-rule";
import { countedForGood, usageState, type UsageState } from "./variable-usage";
import type { VariableUsageHere } from "./variable-usage-view";

interface Listed {
  readonly group: VariableGroup;
  readonly heading: string;
  readonly entries: readonly VariableEntry[];
}

/**
 * The groups with the colours narrowed to the filter, and the filter to
 * draw above them; nothing to draw where the view lists no colours.
 */
export function useColourFilter<G extends Listed>({
  shown,
  tokens,
  usage,
  usedOnPage,
  openKey,
  hidden,
}: {
  shown: readonly G[];
  /** The site's variables, whose change can make a colour used or unused. */
  tokens: SiteTokenSet | undefined;
  usage: VariableUsageHere | undefined;
  usedOnPage: ReadonlySet<string> | undefined;
  /** The row whose editor is open, listed whatever the filter. */
  openKey: string | null;
  /** The built-in colours the site hides, left out whatever the filter. */
  hidden?: ReadonlySet<string>;
}): { shown: readonly G[]; control: React.ReactNode } {
  const [filter, setFilter] = React.useState<UsageFilter>("all");
  const colours = shown.find(group => group.group === "colours");
  useCountsAfterChange(filter === "unused", usage, tokens);
  if (colours === undefined) return { shown, control: null };
  const stateOf = (entry: VariableEntry): UsageState =>
    usageState(usage?.reachOf(entry.row.identity));
  const keeps = (entry: VariableEntry): boolean =>
    entry.row.key === openKey ||
    (hidden?.has(entry.row.identity) !== true &&
      keptByUsage(filter, {
        unused: stateOf(entry) === "unused",
        onPage: usedOnPage?.has(entry.row.identity) === true,
      }));
  // A floor nothing is counting further is said as such, never as counting:
  // the note would otherwise stay up for good.
  const floors = colours.entries.filter(entry => stateOf(entry) === "counting");
  const forGood = (entry: VariableEntry): boolean =>
    countedForGood(usage?.reachOf(entry.row.identity));
  const counting = filter === "unused" && floors.some(entry => !forGood(entry));
  const notListable = filter === "unused" && !counting && floors.some(forGood);
  return {
    shown: shown.map(group =>
      group === colours
        ? { ...group, entries: group.entries.filter(keeps) }
        : group
    ),
    control: (
      <ColourUsageFilter
        value={filter}
        onChange={setFilter}
        counting={counting}
        notListable={notListable}
      />
    ),
  };
}

/** How long after a change of the variables the counts are read again. */
const RECOUNT_AFTER_MS = 800;

/**
 * Reads the colours' counts again a moment after the site's variables change,
 * once Unused is chosen: an edit that names a colour through another
 * variable, or stops naming it, changes whether it is used, and the counts
 * say so once the change is saved. A change made under another filter is
 * kept as owed, and read when Unused is chosen.
 */
function useCountsAfterChange(
  unused: boolean,
  usage: VariableUsageHere | undefined,
  tokens: SiteTokenSet | undefined
): void {
  const seen = React.useRef(tokens);
  const owed = React.useRef(false);
  const latest = React.useRef(usage);
  latest.current = usage;
  React.useEffect(() => {
    if (seen.current !== tokens) owed.current = true;
    seen.current = tokens;
    const read = latest.current;
    if (!unused || !owed.current || read === undefined) return undefined;
    // Every colour the site has, whatever a search lists now: a change can
    // name, or stop naming, one the search hides.
    const colours = (tokens?.tokens ?? [])
      .filter(token => token.kind === "color")
      .map(tokenIdentity);
    const timer = window.setTimeout(() => {
      owed.current = false;
      void read.readAgain(colours);
    }, RECOUNT_AFTER_MS);
    return () => window.clearTimeout(timer);
  }, [tokens, unused]);
}

/** The pills, and what is said under them. */
function ColourUsageFilter({
  value,
  onChange,
  counting,
  notListable,
}: {
  value: UsageFilter;
  onChange: (value: UsageFilter) => void;
  counting: boolean;
  /** Some colours' counts are floors nothing is counting further. */
  notListable: boolean;
}): React.JSX.Element {
  return (
    <div className="nx-usage-filter">
      <UsageFilterPills label="Show colors" value={value} onChange={onChange} />
      {counting ? (
        <p className="nx-usage-filter__note" role="status">
          {USAGE_COUNT_WORDS.stillChecking}
        </p>
      ) : null}
      {notListable ? (
        <p className="nx-usage-filter__note" role="status">
          {USAGE_COUNT_WORDS.unusedNotListable}
        </p>
      ) : null}
    </div>
  );
}
