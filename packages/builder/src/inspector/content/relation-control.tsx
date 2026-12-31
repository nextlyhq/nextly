"use client";

/**
 * The Content tab's control for a prop that points at one entry of a
 * collection: `{ type: "relation", relationTo: "<collection>" }`.
 *
 * Only the entry's id is stored, as a media prop stores only the file's: the
 * page resolves it when it draws, so an entry renamed in its collection stays
 * right on the page. The title shown here is read back through the host's
 * `findEntries`, which reads with the signed-in author's own access, so the
 * control never shows an entry the author could not open in the admin.
 *
 * Searching is a field and a list of matches, each a button that chooses it.
 * The list is read when the field is first focused and again as the author
 * types, a short pause after the last key, and a newer read cancels the one in
 * flight so a slow answer cannot replace a later one.
 *
 * @module relation-control
 */

import { Button, Input } from "@nextlyhq/ui";
import { Check } from "lucide-react";
import * as React from "react";

import { FieldRow } from "../field-row";
import { propLabel } from "../inspector";

import type { ContentControlProps, FoundEntry } from "./content-controls";

/** How long typing pauses before the matches are read again. */
const SEARCH_PAUSE_MS = 200;

/** How many matches one read asks for. */
const MATCHES_SHOWN = 10;

type FindEntries = NonNullable<
  NonNullable<ContentControlProps["services"]>["findEntries"]
>;

/** The matches for what is typed, while the field has been focused. */
type Matches =
  | { readonly kind: "idle" }
  | { readonly kind: "loading" }
  | { readonly kind: "found"; readonly entries: readonly FoundEntry[] }
  | { readonly kind: "failed" };

/** What a read answered, with the collection and search it answered. */
type MatchesAnswer = {
  readonly collection: string;
  readonly search: string;
  readonly matches: Extract<Matches, { kind: "found" } | { kind: "failed" }>;
};

const IDLE: Matches = { kind: "idle" };
const LOADING: Matches = { kind: "loading" };

/**
 * Read the matches for `search` in `collection`, once `active`, a pause after
 * the last change, cancelling a read a newer one replaces.
 *
 * Only the answer is kept, with what it answered; that a read is pending is
 * worked out while drawing, from an answer for another search or none yet.
 * Nothing changes as a key is typed: setting a pending state from the effect
 * on every key left an update waiting after each key's drawing, and keys typed
 * faster than React gets a turn between them piled those up until React
 * refused the next key's update as a runaway loop ("Maximum update depth
 * exceeded"), and the field lost that key.
 */
function useMatches(
  find: FindEntries | undefined,
  collection: string | undefined,
  search: string,
  active: boolean
): Matches {
  const [answer, setAnswer] = React.useState<MatchesAnswer | undefined>();
  React.useEffect(() => {
    if (!active || find === undefined || collection === undefined) return;
    const controller = new AbortController();
    const answered = (matches: MatchesAnswer["matches"]): void => {
      if (!controller.signal.aborted) {
        setAnswer({ collection, search, matches });
      }
    };
    const timer = setTimeout(() => {
      find({
        collection,
        search: search.trim(),
        limit: MATCHES_SHOWN,
        signal: controller.signal,
      }).then(
        entries => answered({ kind: "found", entries }),
        () => answered({ kind: "failed" })
      );
    }, SEARCH_PAUSE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [find, collection, search, active]);
  // Not reading: what was last shown stays, as it did when no read ran.
  if (!active || find === undefined || collection === undefined) {
    return answer?.matches ?? IDLE;
  }
  return answer?.collection === collection && answer.search === search
    ? answer.matches
    : LOADING;
}

/**
 * The stored entry's title, read once per id. `undefined` while it is read
 * or when nothing is stored; `null` when the author can't read the entry or
 * it is gone, which the control says rather than showing a bare id.
 */
function useChosenTitle(
  find: FindEntries | undefined,
  collection: string | undefined,
  stored: string | null,
  known: FoundEntry | null
): string | null | undefined {
  const [title, setTitle] = React.useState<{
    id: string;
    title: string | null;
  } | null>(null);
  const knownTitle = known?.id === stored ? known?.title : undefined;
  React.useEffect(() => {
    if (stored === null || knownTitle !== undefined) return;
    if (find === undefined || collection === undefined) return;
    const controller = new AbortController();
    // A failed read names nothing: the entry is said to be unreadable rather
    // than the read's error being shown where a title belongs.
    const titleOf = async (): Promise<string | null> => {
      try {
        const entries = await find({
          collection,
          ids: [stored],
          limit: 1,
          signal: controller.signal,
        });
        return entries.find(entry => entry.id === stored)?.title ?? null;
      } catch {
        return null;
      }
    };
    void titleOf().then(found => {
      if (!controller.signal.aborted) setTitle({ id: stored, title: found });
    });
    return () => controller.abort();
  }, [find, collection, stored, knownTitle]);
  if (stored === null) return undefined;
  if (knownTitle !== undefined) return knownTitle;
  return title?.id === stored ? title.title : undefined;
}

/** What the control says about the stored entry. */
function chosenWords(
  stored: string | null,
  title: string | null | undefined,
  emptyWords: string | undefined
): string {
  // What an empty choice means where the caller says so ("Any venue"), and
  // otherwise that nothing is chosen.
  if (stored === null) return emptyWords ?? "Nothing chosen.";
  if (title === undefined) return "Loading the chosen entry…";
  if (title === null)
    return "An entry you can't open here, or one that was removed.";
  return title;
}

/** Why no entry can be chosen here, or nothing when one can. */
function unavailableWords(
  collection: string | undefined,
  find: FindEntries | undefined
): string | undefined {
  if (collection === undefined) {
    return "This field names no collection to choose from.";
  }
  return find === undefined ? "Entries can't be searched here." : undefined;
}

export function RelationControl({
  id,
  prop,
  disabled,
  onCommit,
  services,
  label: labelOverride,
  emptyWords,
}: ContentControlProps & {
  /** What the control says while nothing is chosen, where that means something. */
  readonly emptyWords?: string | undefined;
}): React.JSX.Element {
  const label = labelOverride ?? propLabel(prop.name, prop.schema);
  const collection =
    typeof prop.schema.relationTo === "string" && prop.schema.relationTo !== ""
      ? prop.schema.relationTo
      : undefined;
  const stored =
    typeof prop.value === "string" && prop.value !== "" ? prop.value : null;
  const find = services?.findEntries;
  const [search, setSearch] = React.useState("");
  const [active, setActive] = React.useState(false);
  // The last entry chosen here, so its title shows at once rather than after
  // a read of what was just picked.
  const [chosen, setChosen] = React.useState<FoundEntry | null>(null);
  const matches = useMatches(find, collection, search, active && !disabled);
  const title = useChosenTitle(find, collection, stored, chosen);
  const unavailable = unavailableWords(collection, find);
  return (
    <FieldRow
      type="above"
      label={label}
      labelId={`${id}-label`}
      data-content-control="relation"
    >
      <div
        className="nx-inspector__relation"
        role="group"
        aria-labelledby={`${id}-label`}
      >
        <div className="nx-inspector__relation-chosen">
          <p className="nx-inspector__note" data-relation-chosen="">
            {chosenWords(stored, title, emptyWords)}
          </p>
          {stored === null ? null : (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={disabled}
              aria-label={`Clear ${label}`}
              onClick={() => onCommit(prop.name, undefined)}
            >
              Clear
            </Button>
          )}
        </div>
        {unavailable === undefined ? (
          <>
            <Input
              id={id}
              type="search"
              value={search}
              disabled={disabled}
              aria-label={`Search ${label}`}
              placeholder="Search"
              onFocus={() => setActive(true)}
              onChange={event => setSearch(event.target.value)}
            />
            <MatchList
              matches={matches}
              stored={stored}
              disabled={disabled}
              onChoose={entry => {
                setChosen(entry);
                onCommit(prop.name, entry.id);
              }}
            />
          </>
        ) : (
          <p className="nx-inspector__note">{unavailable}</p>
        )}
      </div>
    </FieldRow>
  );
}

/** The matches, each a button choosing it, or what the read came to. */
function MatchList({
  matches,
  stored,
  disabled,
  onChoose,
}: {
  matches: Matches;
  stored: string | null;
  disabled: boolean;
  onChoose: (entry: FoundEntry) => void;
}): React.JSX.Element | null {
  if (matches.kind === "idle") return null;
  if (matches.kind === "loading") {
    return (
      <p className="nx-inspector__note" role="status">
        Searching…
      </p>
    );
  }
  if (matches.kind === "failed") {
    return (
      <p className="nx-inspector__note" role="alert">
        The entries couldn&apos;t be loaded. Try again in a moment.
      </p>
    );
  }
  if (matches.entries.length === 0) {
    return (
      <p className="nx-inspector__note" role="status">
        No entries match.
      </p>
    );
  }
  return (
    <ul className="nx-inspector__relation-matches">
      {matches.entries.map(entry => (
        <li key={entry.id}>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={disabled}
            aria-pressed={entry.id === stored}
            // The whole title on hover, since a long one is cut to the row.
            title={entry.title}
            onClick={() => onChoose(entry)}
          >
            <span className="nx-inspector__relation-title">{entry.title}</span>
            {entry.id === stored ? (
              <Check
                aria-hidden="true"
                className="nx-inspector__relation-tick"
              />
            ) : null}
          </Button>
        </li>
      ))}
    </ul>
  );
}
