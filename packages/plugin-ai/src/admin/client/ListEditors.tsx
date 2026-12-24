"use client";

/**
 * The Instructions page's two lists: the protected terms, added by typing
 * and checked by the same rule the server holds them to, and the
 * never-send list, the fields always left out shown fixed beside the ones
 * this site adds from its own collections and Singles.
 *
 * @module admin/client/ListEditors
 */
import { Button, Input } from "@nextlyhq/plugin-sdk/admin";
import { useEffect, useId, useRef, useState, type JSX } from "react";

import { protectedTerms } from "../../instructions/rules";
import type { ContentTypeView, NeverSendEntry } from "../contract";

import { Chip, ChipList, FixedChip, SELECT_CLASS } from "./instruction-parts";
import {
  fieldName,
  listsField,
  neverSendFields,
  typeName,
  type TypesState,
} from "./instructions-model";
import { Announcer, Refusal } from "./parts";

/**
 * The protected terms: a chip for each, with a button that removes it, and
 * a box that adds one. A term is checked with the list it would join, by
 * the rule the server saves with, so a duplicate, an over-long term or one
 * on two lines is refused here in the server's own words.
 */
export function TermsEditor({
  labelId,
  terms,
  refused,
  onChange,
  onTyped,
}: {
  labelId: string;
  terms: readonly string[];
  refused: string | null;
  onChange: (terms: readonly string[]) => void;
  /** Whether a term is typed but not yet added; false once the box goes. */
  onTyped: (typed: boolean) => void;
}): JSX.Element {
  const inputId = useId();
  const problemId = useId();
  const input = useRef<HTMLInputElement>(null);
  const [typed, setTyped] = useState("");
  const holding = typed.trim() !== "";
  useEffect(() => onTyped(holding), [holding, onTyped]);
  useEffect(() => () => onTyped(false), [onTyped]);
  const [problem, setProblem] = useState<string | null>(null);
  const [said, setSaid] = useState("");
  const add = () => {
    if (typed.trim() === "") {
      input.current?.focus();
      return;
    }
    const checked = protectedTerms([...terms, typed]);
    if (checked.problem !== null) {
      setProblem(checked.problem);
      input.current?.focus();
      return;
    }
    onChange(checked.terms);
    setTyped("");
    setProblem(null);
    setSaid(`Added ${typed.trim()}.`);
    input.current?.focus();
  };
  const remove = (term: string) => {
    onChange(terms.filter(each => each !== term));
    setSaid(`Removed ${term}.`);
    input.current?.focus();
  };
  const shown = problem ?? refused;
  return (
    <>
      {terms.length === 0 ? null : (
        <ChipList labelledBy={labelId}>
          {terms.map(term => (
            <Chip
              key={term}
              removeLabel={`Remove ${term}`}
              onRemove={() => remove(term)}
            >
              {term}
            </Chip>
          ))}
        </ChipList>
      )}
      <div className="flex flex-wrap gap-2">
        <Input
          id={inputId}
          ref={input}
          value={typed}
          placeholder="Add a term"
          aria-label="Add a protected term"
          aria-invalid={shown !== null || undefined}
          aria-describedby={shown === null ? undefined : problemId}
          onChange={event => {
            setTyped(event.target.value);
            setProblem(null);
          }}
          onKeyDown={event => {
            if (event.key === "Enter") {
              event.preventDefault();
              add();
            }
          }}
          className="min-w-0 flex-[1_1_180px]"
        />
        <Button type="button" variant="outline" size="md" onClick={add}>
          Add
        </Button>
      </div>
      {shown === null ? null : <Refusal id={problemId}>{shown}</Refusal>}
      <Announcer message={said} />
    </>
  );
}

/**
 * What every AI task leaves out whatever the list says, as the run's own
 * rules hold it: names that mark a secret, email addresses, and form
 * submissions.
 */
const ALWAYS_LEFT_OUT = [
  "Passwords, keys and tokens",
  "People’s email addresses",
  "Form submissions",
];

/** What the field picker says when it offers none, by how the content read stands. */
const NO_FIELD: Record<TypesState, string> = {
  ready: "No other fields to add",
  reading: "Reading the site’s fields…",
  failed: "The site’s fields couldn’t be read",
};

/** A never-send entry's value in the picker. */
function entryValue(entry: NeverSendEntry): string {
  return JSON.stringify([entry.collection, entry.field]);
}

/** A never-send entry as the page names it: `Contact › Phone`. */
function entryName(
  types: readonly ContentTypeView[],
  entry: NeverSendEntry
): string {
  return `${typeName(types, entry.collection)} › ${fieldName(entry.field)}`;
}

/**
 * The never-send list: the fixed items, the site's own as chips (each
 * button sends its field again when a task asks, once saved), and a picker
 * of the fields not yet listed with Add field.
 */
export function NeverSendEditor({
  list,
  types,
  typesState,
  refused,
  onChange,
}: {
  list: readonly NeverSendEntry[];
  types: readonly ContentTypeView[];
  typesState: TypesState;
  refused: string | null;
  onChange: (list: readonly NeverSendEntry[]) => void;
}): JSX.Element {
  const select = useRef<HTMLSelectElement>(null);
  const refusalId = useId();
  const offered = neverSendFields(types).filter(
    entry => !listsField(list, entry)
  );
  const [chosen, setChosen] = useState<string | null>(null);
  const [said, setSaid] = useState("");
  const value =
    chosen !== null && offered.some(entry => entryValue(entry) === chosen)
      ? chosen
      : offered[0] === undefined
        ? ""
        : entryValue(offered[0]);
  const add = () => {
    const entry = offered.find(each => entryValue(each) === value);
    if (entry === undefined) return;
    onChange([...list, entry]);
    setChosen(null);
    setSaid(`${entryName(types, entry)} is left out, once saved.`);
  };
  const remove = (entry: NeverSendEntry) => {
    onChange(list.filter(each => each !== entry));
    setSaid(
      `${entryName(types, entry)} is sent again when a task asks, once saved.`
    );
    select.current?.focus();
  };
  return (
    <>
      <ChipList label="Always left out">
        {ALWAYS_LEFT_OUT.map(item => (
          <FixedChip key={item}>{item}</FixedChip>
        ))}
      </ChipList>
      {list.length === 0 ? null : (
        <ChipList label="Also left out on this site">
          {list.map(entry => {
            const name = entryName(types, entry);
            return (
              <Chip
                key={entryValue(entry)}
                removeLabel={`Send ${name} again when a task asks`}
                onRemove={() => remove(entry)}
              >
                {name}
              </Chip>
            );
          })}
        </ChipList>
      )}
      <div className="flex flex-wrap gap-2">
        <select
          ref={select}
          aria-label="A field to never send"
          aria-describedby={refused === null ? undefined : refusalId}
          value={value}
          disabled={offered.length === 0}
          onChange={event => setChosen(event.target.value)}
          className={`${SELECT_CLASS} flex-[1_1_180px]`}
        >
          {offered.length === 0 ? (
            <option value="">{NO_FIELD[typesState]}</option>
          ) : (
            offered.map(entry => (
              <option key={entryValue(entry)} value={entryValue(entry)}>
                {entryName(types, entry)}
              </option>
            ))
          )}
        </select>
        <Button
          type="button"
          variant="outline"
          size="md"
          aria-disabled={offered.length === 0 || undefined}
          onClick={add}
        >
          Add field
        </Button>
      </div>
      {refused === null ? null : <Refusal id={refusalId}>{refused}</Refusal>}
      <Announcer message={said} />
    </>
  );
}
