/**
 * Small parts of the variables view, kept beside it: the button a Design
 * group's heading becomes when the group folds, what a folded group shows
 * of what it holds, the view's own search box
 * for a view no host searches for, what the view searches for, which groups
 * it lists, and its scrolling body.
 *
 * @module design-group-toggle
 */
import type { SiteTokenSet, TokenMode } from "@nextlyhq/blocks-engine";
import { Input } from "@nextlyhq/ui";
import { ChevronDown, Search } from "lucide-react";
import * as React from "react";

import { fluidRange, lengthInPx } from "../../styles/fluid-size";
import { colourHexOf } from "../../styles/style-colour";

import {
  variableGroups,
  type VariableEntry,
  type VariableGroup,
} from "./tokens-studio";
import { swatchStyle } from "./variable-swatch";

/**
 * Which of the Design panel's groups the author folded, by group id, and
 * the way to fold or open one. The host keeps it, so a group stays folded
 * for that author across reloads.
 */
export interface GroupFolds {
  /** Whether a group is folded, by its id: a set, or a rule over the ids. */
  readonly folded: Pick<ReadonlySet<string>, "has">;
  readonly onFold: (group: string, folded: boolean) => void;
}

/** A section's fold: whether it is folded, and the way to fold or open it. */
export interface SectionFold {
  readonly folded: boolean;
  /** Absent while it cannot fold, as during a search. */
  readonly onToggle: (() => void) | undefined;
}

/**
 * A section's fold, kept under `key` in the author's folds: a search opens
 * it and folds nothing, as it does every variable group. Without folds, the
 * section doesn't fold.
 */
export function sectionFold(
  folds: GroupFolds | undefined,
  key: string,
  searching = false
): SectionFold | undefined {
  if (folds === undefined) return undefined;
  const folded = !searching && folds.folded.has(key);
  return {
    folded,
    onToggle: searching ? undefined : () => folds.onFold(key, !folded),
  };
}

/**
 * The heading of a Design section another part of the panel draws (the
 * fonts, the text styles, the site's text, the fluid screen sizes): its
 * name, or, where it folds, the same fold button as a variable group's,
 * and what it shows of itself while folded.
 */
export function SectionHeading({
  id,
  heading,
  count,
  fold,
  summary,
}: {
  id: string;
  heading: string;
  count: number;
  fold: SectionFold | undefined;
  /** What it shows beside its name while folded; for sight only. */
  summary?: string | undefined;
}): React.JSX.Element {
  return (
    <>
      <h3 className="nx-vars__group-name" id={id}>
        {fold === undefined ? (
          heading
        ) : (
          <GroupToggle
            heading={heading}
            count={count}
            open={!fold.folded}
            onToggle={fold.onToggle}
          />
        )}
      </h3>
      {fold?.folded === true && summary !== undefined ? (
        <span className="nx-vars__group-summary" aria-hidden="true">
          {summary}
        </span>
      ) : null}
    </>
  );
}

/**
 * A Design group's heading as the button that folds it, with how many it
 * holds. Exported so every Design group folds the same way, the ones other
 * panels draw included.
 */
export function GroupToggle({
  heading,
  count,
  open,
  onToggle,
}: {
  heading: string;
  count: number;
  open: boolean;
  /** Absent while it cannot fold, as during a search. */
  onToggle: (() => void) | undefined;
}): React.JSX.Element {
  return (
    <button
      type="button"
      className="nx-vars__group-toggle"
      // Said as "Colours, 12", with the state its expanded flag gives.
      aria-label={`${heading}, ${count}`}
      aria-expanded={open}
      aria-disabled={onToggle === undefined ? true : undefined}
      onClick={onToggle}
    >
      <ChevronDown
        aria-hidden="true"
        size={14}
        className="nx-vars__group-chevron"
      />
      {/* A real space between heading and count, which the flex row does not
          draw: the words drawn stay apart, so the name holds them. */}
      <span className="nx-vars__group-label">{heading}</span>{" "}
      <span className="nx-vars__group-count">{count}</span>
    </button>
  );
}

/**
 * What a folded group shows beside its name, so the author can tell its
 * groups apart without opening them: a strip of its swatches for a group of
 * colors; for sizes, the smallest and largest ("12 → 56px"), and for a few
 * corners each one ("4 · 8 · 16 · pill"); the font names; how many shadows
 * ("2 shadows"). For sight only:
 * the group's name and count say what it is, and opening it lists the rest.
 */
export function GroupSummary({
  group,
  entries,
  tokens,
  mode,
}: {
  group: VariableGroup;
  entries: readonly VariableEntry[];
  /** The set, so a color naming another variable is drawn as it resolves. */
  tokens: SiteTokenSet;
  /** The mode the swatches show, as the rows do. */
  mode: TokenMode;
}): React.JSX.Element | null {
  if (entries.length === 0) return null;
  if (group === "colours") {
    return (
      <span className="nx-vars__group-strip" aria-hidden="true">
        {entries.slice(0, STRIP_MOST).map(entry => (
          <span
            key={entry.row.key}
            className="nx-vars__group-strip-swatch"
            style={swatchStyle(colourHexOf(entry.row.value, tokens, mode))}
          />
        ))}
      </span>
    );
  }
  const words = summaryWords(group, entries);
  if (words === undefined) return null;
  return (
    <span className="nx-vars__group-summary" aria-hidden="true">
      {words}
    </span>
  );
}

/** How many swatches a folded group's strip draws at most. */
const STRIP_MOST = 32;

/** How many corners a folded Radius group names one by one. */
const CORNERS_NAMED = 5;

/** A corner this round or rounder is a pill, whatever the box's size. */
const PILL_PX = 999;

/** A folded group's summary in words, or nothing for a group without one. */
function summaryWords(
  group: VariableGroup,
  entries: readonly VariableEntry[]
): string | undefined {
  if (group === "fonts") return fontNames(entries);
  if (group === "shadows") {
    return `${String(entries.length)} ${entries.length === 1 ? "shadow" : "shadows"}`;
  }
  if (group === "radius") return cornerWords(entries);
  if (group === "type" || group === "spacing" || group === "content") {
    return sizeRange(entries);
  }
  return undefined;
}

/** A length's smallest and largest px: one value twice where it is fixed. */
function pxBounds(value: string): readonly [number, number] | undefined {
  const range = fluidRange(value);
  if (range !== undefined) return [range.minPx, range.maxPx];
  const px = lengthInPx(value);
  return px === undefined ? undefined : [px, px];
}

/** "12 → 56px", or "1152px" for one size. */
function sizeRange(entries: readonly VariableEntry[]): string | undefined {
  const bounds = entries.flatMap(entry => {
    const each = pxBounds(entry.row.value);
    return each === undefined ? [] : [each];
  });
  if (bounds.length === 0) return undefined;
  const least = Math.round(Math.min(...bounds.map(([low]) => low)));
  const most = Math.round(Math.max(...bounds.map(([, high]) => high)));
  return least === most
    ? `${String(least)}px`
    : `${String(least)} → ${String(most)}px`;
}

/** "4 · 8 · 16 · pill": each corner, in px, the first few. */
function cornerWords(entries: readonly VariableEntry[]): string | undefined {
  const corners = entries.flatMap(entry => {
    const each = pxBounds(entry.row.value);
    if (each === undefined) return [];
    return [each[0] >= PILL_PX ? "pill" : String(Math.round(each[0]))];
  });
  if (corners.length === 0) return undefined;
  const named = corners.slice(0, CORNERS_NAMED).join(" · ");
  return corners.length > CORNERS_NAMED ? `${named} · …` : named;
}

/** "Inter · Bebas Neue": the first family each font names, once each. */
function fontNames(entries: readonly VariableEntry[]): string | undefined {
  const names = [
    ...new Set(
      entries.flatMap(entry => {
        if (entry.row.kind !== "fontFamily") return [];
        const first = entry.row.value.split(",")[0]?.trim() ?? "";
        const bare = first.replace(/^["']|["']$/g, "");
        return bare === "" || /var\s*\(/i.test(bare) ? [] : [bare];
      })
    ),
  ];
  return names.length === 0 ? undefined : names.slice(0, 3).join(" · ");
}

/** A variables view's own search box, drawn only where no host searches for it. */
/** What the view's own search box is drawn from. */
interface OwnSearchProps {
  /** Whether it is drawn at all: not where a host keeps the search. */
  shown: boolean;
  query: string;
  onQuery: (query: string) => void;
}

export const OwnSearch: React.ForwardRefExoticComponent<
  OwnSearchProps & React.RefAttributes<HTMLInputElement>
> = React.forwardRef<HTMLInputElement, OwnSearchProps>(function OwnSearch(
  { shown, query, onQuery },
  ref
) {
  if (!shown) return null;
  return (
    <div className="nx-vars__search">
      <Search aria-hidden="true" size={16} />
      <Input
        ref={ref}
        type="search"
        aria-label="Search variables"
        placeholder="Search variables"
        value={query}
        onChange={event => onQuery(event.target.value)}
      />
    </div>
  );
});

/**
 * What the view searches for: the host's search where it keeps one, else
 * the view's own, with the needle both are matched by.
 */
export function useViewSearch(hostSearch: string | undefined): {
  query: string;
  needle: string;
  /** Whether a search is on. */
  searching: boolean;
  setQuery: (query: string) => void;
  /** Whether the view draws its own search box. */
  own: boolean;
} {
  const [ownQuery, setQuery] = React.useState("");
  const query = hostSearch ?? ownQuery;
  const needle = query.trim().toLowerCase();
  return {
    query,
    needle,
    searching: needle !== "",
    setQuery,
    own: hostSearch === undefined,
  };
}

/** The groups of the variables, narrowed to the ones this view lists. */
export function useListedGroups(
  tokens: SiteTokenSet | undefined,
  mode: TokenMode,
  listed: readonly VariableGroup[] | undefined
): ReturnType<typeof variableGroups> {
  return React.useMemo(
    () =>
      tokens === undefined
        ? []
        : variableGroups(tokens, mode).filter(
            group => listed === undefined || listed.includes(group.group)
          ),
    [tokens, mode, listed]
  );
}

/** A data attribute's value for a flag: present and empty, or absent. */
export function markOf(flag: boolean): "" | undefined {
  return flag ? "" : undefined;
}

/** The view's scrolling body: its notes, the header's reports, its groups. */
export function ViewBody({
  notes,
  overlays,
  adds,
  children,
}: {
  notes: React.ReactNode;
  overlays: React.ReactNode;
  /** The adds of groups hidden while empty, after the groups. */
  adds: React.ReactNode;
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <div className="nx-vars__body">
      {notes}
      {overlays}
      {children}
      {adds}
    </div>
  );
}
