"use client";

/**
 * The form that makes a value of any kind but a colour: a name, then the
 * value in the field its own editor gives it, so a length keeps the unit
 * pasted with it and a font is picked from the same list. A font has no name
 * to give: it goes by its family's own.
 *
 * What it edits is a draft (`variable-add-draft.ts`); nothing is written
 * until "Add".
 *
 * @module variable-add-form
 */
import { tokenIdentity, type SiteTokenSet } from "@nextlyhq/blocks-engine";
import { Input } from "@nextlyhq/ui";
import * as React from "react";

import { DESIGN_ADD_WORDS as WORDS } from "../../glossary/editor-words";
import { InheritedValue } from "../../inspector/style-inspector/inherited-value";

import {
  AddForm,
  markedFields,
  rowOf,
  saysWhy,
  type AddFormHost,
} from "./add-popover";
import type { AddsHost } from "./adds-host";
import { PurposeForToken } from "./purpose-field";
import type { NewVariable } from "./tokens-studio";
import {
  addedVariable,
  startedDraft,
  type AddDraft,
  type DraftIssue,
} from "./variable-add-draft";
import { refusalAt, sizeHookOf, useValueWrites } from "./variable-editor";
import { ShadowValue, ShadowVariables } from "./variable-shadow-value";
import {
  SizeModes,
  ValueBeingMade,
  valueFieldFor,
} from "./variable-value-controls";

/** The kinds whose value is typed, so an empty field holds none. */
const TYPED: ReadonlySet<NewVariable> = new Set<NewVariable>([
  "type size",
  "spacing",
  "radius",
  "width",
  "dimension",
  "number",
  "duration",
  "custom",
]);

/**
 * Whether the value's fields are ready to add: none refused and every one
 * filled, or where the first empty one is. A field refused or emptied leaves
 * the value held before it, so the fields on screen are asked rather than
 * the draft.
 */
function fieldsState(
  fields: HTMLElement | null,
  what: NewVariable
): "ready" | "refused" | { readonly empty: "first" | "last" } {
  const marked = markedFields(fields);
  if (marked === "refused") return marked;
  // A shadow's CSS is typed too; its layers' sizes are 0 where none is set,
  // so of those only one emptied of its size counts, which is marked.
  const typed = TYPED.has(what) ? "input, textarea" : "textarea";
  const all = [
    ...(fields?.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
      typed
    ) ?? []),
  ];
  const empty = all.findIndex(field => field.value.trim() === "");
  if (empty === -1 && marked === undefined) return "ready";
  return {
    empty: empty > 0 && empty === all.length - 1 ? "last" : "first",
  };
}

export function VariableAddForm({
  what,
  into,
  fold,
  adds,
  host,
}: {
  what: NewVariable;
  /** The display group it is filed in, as the Spacing steps are; or none. */
  into: string | undefined;
  /** What the list it joins keeps its fold under. */
  fold: string;
  adds: AddsHost;
  host: AddFormHost;
}): React.JSX.Element {
  const id = React.useId();
  const words = WORDS.forms[what];
  const [draft, setDraft] = React.useState<AddDraft>(() =>
    startedDraft(adds.current(), what)
  );
  const [name, setName] = React.useState("");
  const [issue, setIssue] = React.useState<DraftIssue | undefined>();
  // Add was pressed over a field left showing a refused value whose reason
  // has gone with a later change.
  const [marked, setMarked] = React.useState(false);
  // Which field was empty, where a kind has more than one.
  const [emptyAt, setEmptyAt] = React.useState<"first" | "last">("first");
  const fields = React.useRef<HTMLDivElement>(null);
  // A field's reason goes once that field changes, and only then.
  const clear = (field: DraftIssue["field"]): void => {
    setIssue(was => (was?.field === field ? undefined : was));
    if (field === "value") setMarked(false);
  };
  const onDraft = (tokens: SiteTokenSet): void => {
    setDraft(was => ({ ...was, tokens }));
    clear("value");
  };
  const writes = useValueWrites(draft.tokens, onDraft);
  const said = [
    ...new Set([...writes.refusals.values()].map(refusal => refusal.message)),
    ...(writes.note === undefined ? [] : [writes.note]),
    ...(issue === undefined ? [] : [issue.issue]),
    ...(marked ? [WORDS.markedValue] : []),
  ];
  const saidId = `${id}-said`;

  const add = (another: boolean): void => {
    const state = fieldsState(fields.current, what);
    // Why it was refused is most often said already, under the fields.
    if (writes.refusals.size > 0) return;
    if (state === "refused") {
      setMarked(issue?.field !== "value" && !saysWhy(fields.current));
      return;
    }
    if (state !== "ready") setEmptyAt(state.empty);
    const made =
      state !== "ready"
        ? { issue: WORDS.noValue, field: "value" as const }
        : addedVariable(adds.current(), draft, name, into);
    if ("issue" in made) {
      setIssue(made);
      return;
    }
    const token = made.tokens.tokens[made.at];
    if (token === undefined) return;
    adds.onAddValue(made, fold);
    host.added(
      WORDS.added(token.label ?? words.title),
      rowOf(tokenIdentity(token)),
      another
    );
  };

  const nameRefused = issue?.field === "name" ? saidId : undefined;
  return (
    <AddForm
      title={words.title}
      add={words.add}
      host={host}
      issue={{
        id: saidId,
        text: said.length === 0 ? undefined : said.join(" "),
      }}
      onAdd={add}
    >
      {what === "fontFamily" ? null : (
        <div className="nx-vars-editor__field">
          <label className="nx-vars-editor__label" htmlFor={`${id}-name`}>
            {WORDS.name}
          </label>
          <Input
            id={`${id}-name`}
            autoComplete="off"
            placeholder={WORDS.example(words.example)}
            value={name}
            aria-invalid={nameRefused === undefined ? undefined : true}
            aria-describedby={nameRefused}
            onChange={event => {
              setName(event.currentTarget.value);
              clear("name");
            }}
          />
        </div>
      )}
      <div
        ref={fields}
        className="nx-vars-editor__field"
        // Typing again answers "Type a value first."
        onInput={() => clear("value")}
      >
        <ValueBeingMade.Provider value={saidId}>
          <NewValue
            draft={draft}
            onDraft={onDraft}
            writes={writes}
            refusedBy={issue?.field === "value" ? saidId : undefined}
            emptyAt={emptyAt}
            saidId={saidId}
          />
        </ValueBeingMade.Provider>
      </div>
      {/* Outside the value's fields, so choosing it answers nothing said
          about the value. Kept on the draft, which the add writes whole. */}
      <PurposeForToken
        tokens={draft.tokens}
        at={draft.at}
        name={name}
        isNew
        readOnly={false}
        onChange={tokens => setDraft(was => ({ ...was, tokens }))}
      />
    </AddForm>
  );
}

/**
 * The draft's value fields: the one its kind's editor draws, and for a type
 * size its line height under it. One value each: a dark one is set
 * afterwards, in the variable's own editor, as a colour's is.
 */
function NewValue({
  draft,
  onDraft,
  writes,
  refusedBy,
  emptyAt,
  saidId,
}: {
  draft: AddDraft;
  onDraft: (tokens: SiteTokenSet) => void;
  writes: ReturnType<typeof useValueWrites>;
  /** The reason's id, while the form says the value is missing. */
  refusedBy: string | undefined;
  /** Which field that is of, where the kind has two. */
  emptyAt: "first" | "last";
  saidId: string;
}): React.JSX.Element {
  const { tokens, at, what } = draft;
  const field = (
    position: number,
    label: string,
    missing: string | undefined
  ): React.JSX.Element | null => {
    const token = tokens.tokens[position];
    if (token === undefined) return null;
    const props = {
      label,
      value: token.values.light,
      readOnly: false,
      refusedBy:
        refusalAt(
          { fields: writes.refusals, describedBy: saidId },
          position,
          "light"
        ) ?? missing,
      onCommit: (value: string) => writes.writeValue(position, "light", value),
      onPreview: (text: string | null) =>
        writes.previewValue(position, "light", text),
    };
    if (token.kind === "shadow") return <ShadowValue {...props} mode={null} />;
    const size = sizeHookOf({ token, tokens, at: position, onChange: onDraft });
    if (size !== undefined) {
      return <SizeModes {...props} heading={label} fluid={size} />;
    }
    const Field = valueFieldFor(token);
    return <Field {...props} />;
  };
  if (what === "type size") {
    const unsized = emptyAt === "first";
    return (
      <>
        {field(at, WORDS.size, unsized ? refusedBy : undefined)}
        {field(at + 1, WORDS.lineHeight, unsized ? undefined : refusedBy)}
      </>
    );
  }
  return (
    // A shadow's Color offers the site's color variables, and a font with
    // none picked says to choose one, where a block's would say "Default".
    <ShadowVariables.Provider value={tokens}>
      <InheritedValue.Provider
        value={what === "fontFamily" ? WORDS.chooseFont : undefined}
      >
        {field(at, WORDS.value, refusedBy)}
      </InheritedValue.Provider>
    </ShadowVariables.Provider>
  );
}
