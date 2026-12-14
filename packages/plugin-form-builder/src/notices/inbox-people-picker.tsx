"use client";

/**
 * Picks the admin users told in their Inbox about each new submission to a
 * form: the people chosen as removable chips, and a search to add more.
 *
 * The form stores only user ids, so the names shown come from the plugin's
 * people route: `?ids=` names the people already chosen, `?q=` finds people to
 * add. Someone who may edit forms but may not see users is refused by that
 * route, and then sees how many people are chosen without being able to
 * change it.
 *
 * @module notices/inbox-people-picker
 */
import { Badge, Button, Input } from "@nextlyhq/ui";
import { X } from "lucide-react";
import { type JSX, useEffect, useState } from "react";
import { z } from "zod";

import { INBOX_RECIPIENTS_MAX } from "../utils/form-settings";

import type { InboxPerson } from "./inbox-people-route";

/** The route that finds people and names the ones already chosen. */
export const INBOX_PEOPLE_URL =
  "/admin/api/plugins/@nextlyhq/plugin-form-builder/inbox-people";

/** Shown in place of the picker to someone who may not see users. */
export const INBOX_PEOPLE_READ_ONLY =
  "Only someone who can see users can change this.";

/** Shown when the people route fails for any reason but a refusal. */
export const INBOX_PEOPLE_FAILED = "Couldn't load people.";

// The route's answer (a lookup by id carries no email) is outside input: read through a schema, so a shape the
// picker does not expect is a failure it says so about rather than a crash.
// `meta` and any other key are ignored.
const peopleAnswer = z.object({
  items: z.array(
    z.object({
      id: z.string(),
      name: z.string().nullable(),
      email: z.string().nullable(),
    })
  ),
});

type PeopleAnswer =
  | { kind: "people"; people: InboxPerson[] }
  | { kind: "forbidden" }
  | { kind: "failed" };

/** Reads the people route with `search` as its query string. */
async function readPeople(search: string): Promise<PeopleAnswer> {
  try {
    const response = await fetch(`${INBOX_PEOPLE_URL}?${search}`, {
      credentials: "include",
    });
    if (response.status === 403) return { kind: "forbidden" };
    if (!response.ok) return { kind: "failed" };
    const parsed = peopleAnswer.safeParse(await response.json());
    return parsed.success
      ? { kind: "people", people: parsed.data.items }
      : { kind: "failed" };
  } catch {
    return { kind: "failed" };
  }
}

/**
 * What a person shows as: their name, else their email, else a plain stand-in.
 * `undefined` is a chosen id the route no longer returns: the user is gone,
 * and the chip stays so it can be removed.
 */
function personLabel(person: InboxPerson | undefined): string {
  if (person === undefined) return "Removed user";
  return person.name?.trim() || person.email?.trim() || "Unnamed person";
}

/** The email under a result's name; none when the name already is the email. */
function secondLine(person: InboxPerson): string | null {
  return person.name?.trim() ? person.email?.trim() || null : null;
}

/** How many people are chosen, in words. */
function chosenCountText(count: number): string {
  if (count === 0) return "No one chosen";
  return count === 1 ? "1 person chosen" : `${count} people chosen`;
}

/** `current` with `people` added, a later answer replacing an earlier one. */
function withPeople(
  current: Readonly<Record<string, InboxPerson>>,
  people: readonly InboxPerson[]
): Readonly<Record<string, InboxPerson>> {
  const next = { ...current };
  for (const person of people) {
    // A search answer carries the email a lookup by id does not, so an entry
    // with an email is never replaced by one without.
    const earlier = next[person.id];
    next[person.id] = {
      ...person,
      email: person.email ?? earlier?.email ?? null,
    };
  }
  return next;
}

export interface InboxPeoplePickerProps {
  /** The chosen user ids, in the order they were added. */
  value: readonly string[];
  onChange: (ids: string[]) => void;
  /** The search input's id, so the row's label names it. */
  id: string;
  /** The id of the row's description, read out with the search input. */
  describedBy?: string;
}

/** What the people route has said about the chosen ids and the search. */
interface InboxPeopleState {
  /** Refused: this person may not see users. */
  forbidden: boolean;
  /** Everyone either answer has named, by id: chips and results read from it. */
  known: Readonly<Record<string, InboxPerson>>;
  /**
   * Chosen ids a lookup has answered for, found or not; one answered and not
   * known is a removed user.
   */
  answered: ReadonlySet<string>;
  /** The lookup of the chosen ids still waiting for one failed. */
  lookupFailed: boolean;
  /** The search text typed. */
  query: string;
  setQuery: (query: string) => void;
  /** The search text a request was sent for, once typing settled. */
  applied: string;
  /** This search's answer; `null` while it is in flight. */
  search: PeopleAnswer | null;
  /** Repeats whichever request failed. */
  retry: () => void;
}

/** Reads the chosen ids' names and the search's people from the route. */
function useInboxPeople(value: readonly string[]): InboxPeopleState {
  const [known, setKnown] = useState<Readonly<Record<string, InboxPerson>>>({});
  const [answered, setAnswered] = useState<ReadonlySet<string>>(
    () => new Set()
  );
  const [forbidden, setForbidden] = useState(false);
  // The chosen ids a lookup failed for, as `pendingKey` spelled them. The
  // failure is said only while those are still the ids waiting: once a chosen
  // person is removed, or a search names them, it no longer stands.
  const [failedKey, setFailedKey] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [applied, setApplied] = useState("");
  // Bumped by "Try again", which repeats whichever request failed.
  const [attempt, setAttempt] = useState(0);
  // The answer to one search, under the search and attempt it answers, so a
  // search still in flight reads as loading without a state set to say so.
  const [searchAnswer, setSearchAnswer] = useState<{
    key: string;
    answer: PeopleAnswer;
  } | null>(null);

  // Typing should not send a request per keystroke.
  useEffect(() => {
    const timer = setTimeout(() => setApplied(query.trim()), 250);
    return () => clearTimeout(timer);
  }, [query]);

  // The chosen ids no answer has named yet, as one value so the lookup runs
  // when that set changes rather than whenever the array is a new one.
  const pendingKey = JSON.stringify(
    value.filter(each => known[each] === undefined && !answered.has(each))
  );

  useEffect(() => {
    const ids = JSON.parse(pendingKey) as string[];
    if (ids.length === 0 || forbidden) return;
    let cancelled = false;
    void readPeople(`ids=${ids.map(encodeURIComponent).join(",")}`).then(
      answer => {
        if (cancelled) return;
        if (answer.kind === "forbidden") {
          setForbidden(true);
          return;
        }
        if (answer.kind === "failed") {
          setFailedKey(JSON.stringify(ids));
          return;
        }
        setFailedKey(null);
        setKnown(current => withPeople(current, answer.people));
        setAnswered(current => new Set([...current, ...ids]));
      }
    );
    return () => {
      cancelled = true;
    };
  }, [pendingKey, forbidden, attempt]);

  const searchKey = `${attempt}:${applied}`;

  // Runs from the start, with no text: it lists the first people to add, and
  // a refusal shows the read-only view before anyone types.
  useEffect(() => {
    if (forbidden) return;
    let cancelled = false;
    void readPeople(`q=${encodeURIComponent(applied)}`).then(answer => {
      if (cancelled) return;
      if (answer.kind === "forbidden") {
        setForbidden(true);
        return;
      }
      if (answer.kind === "people") {
        setKnown(current => withPeople(current, answer.people));
      }
      setSearchAnswer({ key: searchKey, answer });
    });
    return () => {
      cancelled = true;
    };
  }, [applied, forbidden, searchKey]);

  // An answer to an earlier search or attempt is not this search's answer.
  const search =
    searchAnswer !== null && searchAnswer.key === searchKey
      ? searchAnswer.answer
      : null;
  const lookupFailed = failedKey !== null && failedKey === pendingKey;
  const retry = () => {
    setFailedKey(null);
    setAttempt(current => current + 1);
  };

  return {
    forbidden,
    known,
    answered,
    lookupFailed,
    query,
    setQuery,
    applied,
    search,
    retry,
  };
}

/** The chosen people as removable chips, or "No one chosen". */
function ChosenChips({
  value,
  known,
  answered,
  lookupFailed,
  onRemove,
}: {
  value: readonly string[];
  known: InboxPeopleState["known"];
  answered: InboxPeopleState["answered"];
  lookupFailed: boolean;
  onRemove: (id: string) => void;
}): JSX.Element {
  if (value.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">{chosenCountText(0)}</p>
    );
  }
  return (
    <ul aria-label="People chosen" className="flex flex-wrap gap-1.5">
      {value.map(chosen => {
        const person = known[chosen];
        // Not yet answered for: neither a name nor "removed" is known. Once
        // the lookup has failed it is no longer waiting, and the status line
        // says the failure once.
        const unanswered = person === undefined && !answered.has(chosen);
        const waiting = unanswered && !lookupFailed;
        const label = waiting
          ? "Loading…"
          : unanswered
            ? "Unknown person"
            : personLabel(person);
        return (
          <li key={chosen}>
            {/* Grows with a long name, which wraps rather than spilling past
                the chip on a narrow screen. */}
            <Badge
              variant="outline"
              className="h-auto min-h-[22px] max-w-full gap-1 py-0.5 pl-2 pr-1 text-xs font-medium"
            >
              <span className="min-w-0 break-words">{label}</span>
              <button
                type="button"
                className="shrink-0 rounded-sm p-0.5 text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                aria-label={waiting ? "Remove this person" : `Remove ${label}`}
                onClick={() => onRemove(chosen)}
              >
                <X className="h-3 w-3" aria-hidden="true" />
              </button>
            </Badge>
          </li>
        );
      })}
    </ul>
  );
}

/** A failure with "Try again", or that the search is loading. */
function SearchStatus({
  failed,
  loading,
  onRetry,
}: {
  failed: boolean;
  loading: boolean;
  onRetry: () => void;
}): JSX.Element {
  return (
    // Announced as it changes, so a screen reader hears the search settle.
    <div role="status" aria-live="polite">
      {failed ? (
        <div className="flex flex-wrap items-center gap-2 text-xs text-destructive">
          <span>{INBOX_PEOPLE_FAILED}</span>
          <Button type="button" size="sm" variant="outline" onClick={onRetry}>
            Try again
          </Button>
        </div>
      ) : loading ? (
        <p className="text-xs text-muted-foreground">Loading people…</p>
      ) : null}
    </div>
  );
}

/** The search's people not yet chosen, each a button that adds them. */
function AddList({
  people,
  applied,
  onAdd,
}: {
  people: readonly InboxPerson[];
  applied: string;
  onAdd: (person: InboxPerson) => void;
}): JSX.Element {
  if (people.length === 0) {
    return (
      <p className="text-xs text-muted-foreground">
        {applied ? `No one matches "${applied}".` : "No one to add."}
      </p>
    );
  }
  return (
    <ul
      aria-label="People to add"
      className="flex max-h-64 w-full flex-col divide-y divide-border overflow-y-auto rounded-md border border-border sm:w-72"
    >
      {people.map(person => (
        <li key={person.id}>
          <button
            type="button"
            className="flex w-full flex-col items-start px-3 py-2 text-left text-sm hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            onClick={() => onAdd(person)}
          >
            {/* Named by what it shows, after a hidden "Add": the space is a
                text node of its own, since a name computed from the hidden
                span alone can drop its trailing space ("AddAda"). */}
            <span className="font-medium">
              <span className="sr-only">Add</span> {personLabel(person)}
            </span>
            {secondLine(person) ? (
              <span className="text-xs text-muted-foreground">
                {secondLine(person)}
              </span>
            ) : null}
          </button>
        </li>
      ))}
    </ul>
  );
}

export function InboxPeoplePicker({
  value,
  onChange,
  id,
  describedBy,
}: InboxPeoplePickerProps): JSX.Element {
  const people = useInboxPeople(value);
  const { search } = people;

  if (people.forbidden) {
    return (
      <div className="space-y-1">
        <p className="text-sm">{chosenCountText(value.length)}</p>
        <p className="text-xs text-muted-foreground">
          {INBOX_PEOPLE_READ_ONLY}
        </p>
      </div>
    );
  }

  const atLimit = value.length >= INBOX_RECIPIENTS_MAX;
  const add = (person: InboxPerson) => {
    if (atLimit || value.includes(person.id)) return;
    onChange([...value, person.id]);
  };
  const remove = (removed: string) =>
    onChange(value.filter(each => each !== removed));

  return (
    <div className="flex flex-col gap-3">
      <ChosenChips
        value={value}
        known={people.known}
        answered={people.answered}
        lookupFailed={people.lookupFailed}
        onRemove={remove}
      />

      <div className="flex flex-col gap-1">
        <Input
          id={id}
          type="search"
          aria-describedby={describedBy}
          className="w-full sm:w-72"
          value={people.query}
          disabled={atLimit}
          placeholder="Search people by name or email"
          onChange={event => people.setQuery(event.target.value)}
          onKeyDown={event => {
            // Enter in a search box must not submit the editor's form.
            if (event.key === "Enter") event.preventDefault();
          }}
        />
        <p className="text-xs text-muted-foreground">
          {atLimit
            ? `Up to ${INBOX_RECIPIENTS_MAX} people. Remove someone to add another.`
            : `Up to ${INBOX_RECIPIENTS_MAX} people.`}
        </p>
      </div>

      <SearchStatus
        failed={people.lookupFailed || search?.kind === "failed"}
        loading={search === null && !atLimit}
        onRetry={people.retry}
      />

      {!atLimit && search?.kind === "people" ? (
        <AddList
          people={search.people.filter(person => !value.includes(person.id))}
          applied={people.applied}
          onAdd={add}
        />
      ) : null}
    </div>
  );
}
