"use client";

/**
 * The bar above a past version in the editor: which version is shown, what it
 * is compared with, how many fields changed, and a way through the changes.
 *
 * One bar rather than a banner plus controls in the panel: what is on screen,
 * against what, and how much differs are one question, and the reader asks it
 * where they are reading.
 *
 * @module components/features/versions/VersionComparisonBar
 */

import { ArrowLeft, History } from "lucide-react";
import { useId, type JSX } from "react";

import {
  Button,
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "@admin/components/ui";
import { formatDateTime } from "@admin/lib/dates/format";
import { cn } from "@admin/lib/utils";
import type { VersionMeta } from "@admin/services/versionApi";

import { ChangeNav } from "./ChangeNav";
import { versionAuthorLabel } from "./version-author";
import { changesCountText, type ChangesState } from "./version-changes";
import type { ComparisonOption, Predecessor } from "./version-pairing";
import type { ComparisonFrom } from "./version-search-params";

/** The "Compared with" picker: what is chosen, and what may be. */
export interface CompareChoice {
  /** The baseline chosen: a baseline's name, or a version's number. */
  value: ComparisonFrom;
  /** The baselines offered, the version before it first. */
  options: readonly ComparisonOption[];
  /** Every other loaded version in the shown version's language, newest first. */
  versions: readonly VersionMeta[];
  /** Loads the next page of older versions, while there are more to load. */
  loadOlder?: () => void;
  onChange: (next: ComparisonFrom) => void;
}

/**
 * The choice that loads older versions. Not a baseline's name nor a
 * version's number, so it can never be read as a choice of either.
 */
const LOAD_OLDER = "__load-older";

export interface VersionComparisonBarProps {
  versionNo: number;
  /** The version's name, time and author, once read. */
  about: VersionMeta | null;
  comparedWith: Predecessor;
  /**
   * The two versions compared, oldest first, once both are known: the line
   * under the controls reads the change from one to the other.
   */
  pair?: { from: number; to: number } | null;
  /** The "Compared with" picker; without it the bar says what it compares with. */
  compare?: CompareChoice;
  changes: ChangesState;
  /** Which change is current, counted from zero. */
  position: number;
  /** The change the position is on, named as its field is, for the move's announcement. */
  currentLabel?: string;
  /** Moves to the previous (-1) or next (1) change. */
  onMove: (delta: -1 | 1) => void;
  /** Shows the history list again, where the panel stepped aside. */
  onBackToHistory?: () => void;
  /** Opens the full comparison with the version before, where offered. */
  onOpenComparison?: () => void;
  /** Opens the full comparison with the current version, where offered. */
  onCompareCurrent?: () => void;
  /** The inline or side-by-side toggle, where there are changes to lay out. */
  layoutToggle?: React.ReactNode;
  /**
   * Whether the document has the Draft/Published lifecycle, which decides
   * how the label names the version's state; a document without it records
   * its own status word, said as recorded. True where the caller cannot say.
   */
  lifecycle?: boolean;
  /**
   * Overrides the bar's own card surface, for a host that draws it inside a
   * band of its own (the editor's banners under its document bar).
   */
  className?: string;
}

/** How a version is named: its own name when it has one, else its number. */
function versionTitle(versionNo: number, about: VersionMeta | null): string {
  return about?.label ? `“${about.label}”` : `Version ${versionNo}`;
}

/** What the count says, in words a reader can act on. */
function countText(changes: ChangesState): string {
  switch (changes.kind) {
    case "reading":
      return "Reading what changed…";
    case "failed":
      return "What changed could not be read.";
    case "refused":
      return changes.reason;
    case "first":
      return "The first version, shown on its own.";
    case "ready":
      return changesCountText(changes);
  }
}

/**
 * Whether the version was published, said in words beside the author, so the
 * label says what this version was rather than what the document is now.
 * With the Draft/Published lifecycle the two words cover every status; a
 * document without it records its own ("archived"), which is said as it was
 * recorded rather than being called a draft.
 */
function publishedWord(about: VersionMeta, lifecycle: boolean | undefined) {
  if (lifecycle === false) {
    const status = about.status;
    return status.charAt(0).toUpperCase() + status.slice(1);
  }
  return about.status === "published" ? "Published" : "Draft";
}

/**
 * The version's own label: its name, or else when it was saved, first; then
 * when (after a name), by whom, whether it was published, and its number
 * second. Until the version's record has arrived, its number alone.
 */
function versionLabelParts(
  versionNo: number,
  about: VersionMeta | null,
  lifecycle: boolean | undefined
): { lead: string; detail: string | null } {
  if (about === null) return { lead: `Version ${versionNo}`, detail: null };
  const when = formatDateTime(about.createdAt);
  // The language leads the detail on a localized document, since the version
  // reads in it whatever language the editor is in.
  const detail = [
    ...(about.locale ? [about.locale.toUpperCase()] : []),
    ...(about.label ? [when] : []),
    versionAuthorLabel(about),
    publishedWord(about, lifecycle),
    `v${versionNo}`,
  ].join(" · ");
  return { lead: about.label ? `“${about.label}”` : when, detail };
}

/** What is shown: the version's own label, its name or time leading. */
function ViewingLine({
  versionNo,
  about,
  lifecycle,
}: {
  versionNo: number;
  about: VersionMeta | null;
  lifecycle: boolean | undefined;
}) {
  const { lead, detail } = versionLabelParts(versionNo, about, lifecycle);
  return (
    <p className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
      <History
        className="h-4 w-4 shrink-0 self-center text-muted-foreground"
        aria-hidden="true"
      />
      <span className="text-foreground">
        Viewing <span className="font-semibold">{lead}</span>
      </span>
      {detail ? (
        <span className="text-xs text-muted-foreground">{detail}</span>
      ) : null}
    </p>
  );
}

/** What the version is compared with, in words. */
function baselineText(comparedWith: Predecessor): string {
  if (comparedWith.kind === "version") {
    return `the version before it (Version ${comparedWith.versionNo})`;
  }
  return comparedWith.kind === "first"
    ? "nothing before it"
    : "the version before it";
}

/** A version as the picker lists it: its name, when, and by whom. */
function versionChoiceLabel(meta: VersionMeta): string {
  const versionNo = meta.versionNo ?? 0;
  return [
    meta.label ? `“${meta.label}” (v${versionNo})` : `Version ${versionNo}`,
    formatDateTime(meta.createdAt),
    versionAuthorLabel(meta),
  ].join(" · ");
}

/** A picker's value read back: a version's number, or a baseline's name. */
function choiceOf(value: string): ComparisonFrom {
  return /^[1-9]\d*$/.test(value) ? Number(value) : value;
}

/**
 * "Compared with", and the picker that chooses it: the version before it
 * (the default), the baselines the server has an answer for, and any other
 * version in the shown version's language. Choosing one compares again in
 * place; the count beside it says the new answer.
 */
function ComparedWithPicker({ compare }: { compare: CompareChoice }) {
  const labelId = useId();
  const value = String(compare.value);
  const listed = compare.versions.some(v => String(v.versionNo) === value);
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <span id={labelId} className="text-muted-foreground">
        Compared with
      </span>
      <Select
        value={value}
        onValueChange={next => {
          // Loading older versions keeps the choice the bar already holds.
          if (next === LOAD_OLDER) compare.loadOlder?.();
          else compare.onChange(choiceOf(next));
        }}
      >
        <SelectTrigger
          className="h-8 w-auto max-w-full gap-2 text-sm"
          aria-labelledby={labelId}
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            {compare.options.map(option => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </SelectGroup>
          {compare.versions.length > 0 ||
          compare.loadOlder !== undefined ||
          (typeof compare.value === "number" && !listed) ? (
            <>
              <SelectSeparator />
              <SelectGroup>
                <SelectLabel>Pick a version</SelectLabel>
                {/* A version a link names beyond the loaded history is
                    offered as itself, so the picker says what is compared. */}
                {typeof compare.value === "number" && !listed ? (
                  <SelectItem value={value}>Version {compare.value}</SelectItem>
                ) : null}
                {compare.versions.map(v => (
                  <SelectItem key={v.versionNo} value={String(v.versionNo)}>
                    {versionChoiceLabel(v)}
                  </SelectItem>
                ))}
                {compare.loadOlder ? (
                  <SelectItem value={LOAD_OLDER}>
                    Load older versions
                  </SelectItem>
                ) : null}
              </SelectGroup>
            </>
          ) : null}
        </SelectContent>
      </Select>
    </div>
  );
}

/**
 * Which way the change is read: from the older of the two to the newer. A
 * baseline newer than the version on screen reads as what happened since it.
 */
function ChangeRange({
  pair,
  versionNo,
  about,
}: {
  pair: { from: number; to: number };
  versionNo: number;
  about: VersionMeta | null;
}) {
  const nameOf = (n: number) =>
    n === versionNo ? versionTitle(versionNo, about) : `Version ${n}`;
  return (
    <p className="text-xs text-muted-foreground">
      Changes from{" "}
      <span className="font-medium text-foreground">{nameOf(pair.from)}</span>{" "}
      to <span className="font-medium text-foreground">{nameOf(pair.to)}</span>.
      {pair.from === versionNo
        ? " Read it as what happened since this version."
        : null}
    </p>
  );
}

/**
 * The full comparisons, offered here where the panel stepped aside and
 * cannot offer them itself.
 */
function FullComparisonLinks({
  onOpenComparison,
  onCompareCurrent,
}: {
  onOpenComparison?: () => void;
  onCompareCurrent?: () => void;
}) {
  if (!onOpenComparison && !onCompareCurrent) return null;
  return (
    <div className="flex flex-wrap gap-2">
      {onOpenComparison ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={onOpenComparison}
        >
          Open full comparison
        </Button>
      ) : null}
      {onCompareCurrent ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={onCompareCurrent}
        >
          Compare with current
        </Button>
      ) : null}
    </div>
  );
}

export function VersionComparisonBar({
  versionNo,
  about,
  lifecycle,
  comparedWith,
  pair,
  compare,
  changes,
  position,
  currentLabel,
  onMove,
  onBackToHistory,
  onOpenComparison,
  onCompareCurrent,
  layoutToggle,
  className,
}: VersionComparisonBarProps): JSX.Element {
  const changed = changes.kind === "ready" ? changes.changed : 0;
  return (
    <section
      aria-label="Comparison"
      className={cn(
        "mb-6 flex flex-col gap-3 rounded-lg border border-border bg-card p-4 text-sm",
        className
      )}
    >
      {onBackToHistory ? (
        // Where the panel stepped aside, the way back to the list leads.
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="-ml-2 -mt-1 self-start"
          onClick={onBackToHistory}
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          History
        </Button>
      ) : null}
      <ViewingLine versionNo={versionNo} about={about} lifecycle={lifecycle} />
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
        {compare ? (
          <ComparedWithPicker compare={compare} />
        ) : (
          <p className="text-muted-foreground">
            Compared with{" "}
            <span className="text-foreground">
              {baselineText(comparedWith)}
            </span>
          </p>
        )}
        <p
          role="status"
          className={
            changes.kind === "ready"
              ? "font-semibold text-foreground"
              : "text-muted-foreground"
          }
        >
          {countText(changes)}
        </p>
        {changes.kind === "failed" ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={changes.retry}
          >
            Try again
          </Button>
        ) : null}
        {changed > 0 ? (
          <ChangeNav
            changed={changed}
            position={position}
            onMove={onMove}
            currentLabel={currentLabel}
            className="hidden sm:flex"
          />
        ) : null}
        {layoutToggle}
      </div>
      {pair ? (
        <ChangeRange pair={pair} versionNo={versionNo} about={about} />
      ) : comparedWith.kind === "version" ? (
        <ChangeRange
          pair={{ from: comparedWith.versionNo, to: versionNo }}
          versionNo={versionNo}
          about={about}
        />
      ) : null}
      <FullComparisonLinks
        onOpenComparison={onOpenComparison}
        onCompareCurrent={onCompareCurrent}
      />
    </section>
  );
}
