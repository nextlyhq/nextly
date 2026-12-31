/**
 * A title edited in place, in a panel's row: Enter keeps it, Escape leaves
 * it, and leaving the field keeps it. An empty title is no change.
 *
 * A page's title (`limited`) is held to the title rule as it is typed: how
 * many characters are left once it nears 200, and a title that is blank or
 * too long refused on the field, which stays open with what was typed, never
 * cut, until it is corrected or Escape leaves it. A refusal the save itself
 * answers (`onDone` resolving to its words) is said on the field the same way.
 *
 * @module admin/editor/shared/rename-field
 */
import { isInvisibleText } from "@nextlyhq/blocks-engine";
import { Input } from "@nextlyhq/ui";
import * as React from "react";

import { PAGE_TITLE_WORDS } from "../../../pages-write-contract";

import { CharactersLeft, TitleProblem, useTitleLimit } from "./title-limit";

/**
 * What a kept title comes to: nothing, or, for a limited title, the words
 * the save refused it with, said on the field.
 */
type RenameAnswer = void | string | undefined;

/** The title, edited where it stands: Enter keeps it, Escape leaves it. */
export function RenameField({
  title,
  onDone,
  label = "Page title",
  limited = false,
}: {
  title: string;
  onDone: (title: string | null) => RenameAnswer | Promise<RenameAnswer>;
  /** What the field is called, said by a screen reader. */
  label?: string;
  /** Whether this is a page's title, held to the title rule. */
  limited?: boolean;
}): React.JSX.Element {
  const [value, setValue] = React.useState(title);
  const limit = useTitleLimit(value, text => text.trim());
  // Set once a keep was refused: blank, or the save's own words.
  const [refused, setRefused] = React.useState<string | undefined>(undefined);
  const id = React.useId();
  const saving = React.useRef(false);
  // While a kept title is on its way the field takes no more typing, so
  // nothing typed then is lost when the row closes on its answer.
  const [pending, setPending] = React.useState(false);
  const finish = (keep: boolean) => {
    const next = value.trim();
    if (!limited) {
      void onDone(keep && next !== "" ? next : null);
      return;
    }
    if (!keep) {
      void onDone(null);
      return;
    }
    // A title left as it was is no change, even one stored over the limit.
    if (next === title) {
      void onDone(null);
      return;
    }
    // Kept only once it meets the rule; the field stays, with the text.
    if (limit.tooLong !== undefined) return;
    if (isInvisibleText(next)) {
      setRefused(PAGE_TITLE_WORDS.needed);
      return;
    }
    // One save at a time: Enter, then the blur as the row closes, keep once;
    // and a title the save refused is not sent again until it is changed.
    if (saving.current || refused !== undefined) return;
    saving.current = true;
    setPending(true);
    void Promise.resolve(onDone(next)).then(answer => {
      saving.current = false;
      setPending(false);
      if (typeof answer === "string") setRefused(answer);
    });
  };
  const input = (
    <Input
      aria-label={label}
      autoFocus
      value={value}
      onChange={event => {
        setValue(event.target.value);
        setRefused(undefined);
      }}
      onBlur={() => finish(true)}
      onKeyDown={event => {
        if (event.key === "Enter") finish(true);
        if (event.key === "Escape") finish(false);
      }}
      className="nx-pb-rename"
      {...(limited ? limitedInputProps(id, limit, refused) : {})}
      {...(pending ? { readOnly: true, "aria-busy": true } : {})}
    />
  );
  if (!limited) return input;
  const problem = limit.tooLong ?? refused;
  return (
    <div className="nx-pb-rename-field">
      {input}
      <CharactersLeft id={`${id}-left`} left={limit.left} />
      <TitleProblem id={`${id}-problem`} problem={problem} />
    </div>
  );
}

/** A limited field's description and state: its count and its refusal. */
function limitedInputProps(
  id: string,
  limit: ReturnType<typeof useTitleLimit>,
  refused: string | undefined
) {
  const problem = limit.tooLong ?? refused;
  const describedBy = [
    problem === undefined ? undefined : `${id}-problem`,
    limit.left === undefined ? undefined : `${id}-left`,
  ].filter(part => part !== undefined);
  return {
    ...limit.composition,
    "aria-invalid": problem === undefined ? undefined : true,
    "aria-describedby":
      describedBy.length === 0 ? undefined : describedBy.join(" "),
  };
}
