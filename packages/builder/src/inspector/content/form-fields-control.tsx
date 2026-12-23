"use client";

/**
 * A Form's Fields, as the author edits them: one row per field, named by its
 * label and type, dragged by its handle into a new order, opened to edit it,
 * and "+ Add field" below.
 *
 * Open, a field shows its label, its type, Required, a Dropdown's or a
 * Choice's options, and under Advanced the name its answer is sent under.
 *
 * **A field's name is written once.** A new field is named "New field",
 * "New field 2"… and its sent name (made from that label, unique in the
 * form) is written as it is added. A field stored without a name gets the
 * name it is sent under now written the first time the list is changed,
 * before the change, so renaming, translating or moving it never changes
 * the key its answers arrive under. The names are the block's own
 * (`formFields`), so the name shown is the name sent.
 *
 * At the most fields a form draws, "+ Add field" is off and says why beside
 * it.
 *
 * Every change writes the whole list once, as one step to undo. Text commits
 * on blur, as every inspector field does. The handle moves a field with the
 * arrow keys too, so the order is reachable without a pointer.
 *
 * @module form-fields-control
 */
import type { PropSchema } from "@nextlyhq/blocks-engine";
import { FORM_MAX_FIELDS, formFields } from "@nextlyhq/blocks-react";
import {
  Button,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Switch,
} from "@nextlyhq/ui";
import { ChevronDown, GripVertical, Trash2, X } from "lucide-react";
import * as React from "react";

import { useStoredDraft } from "../../store/stored-draft";
import { FieldRow } from "../field-row";

import { declaredTextLimit, useLimitedField } from "./text-limit";

/** One field as stored, as this control reads and writes it. */
export interface FormFieldSpec {
  label?: string;
  name?: string;
  type?: string;
  required?: boolean;
  options?: string[];
}

/** A field type the block offers, and the words it is offered under. */
export interface FieldTypeChoice {
  readonly value: string;
  readonly words: string;
}

/**
 * The limits the block declares on a field's texts, read from the Fields
 * prop's item schema: its Label and each of its Options.
 */
export interface FieldTextLimits {
  readonly label?: number | undefined;
  readonly option?: number | undefined;
}

/** A field's text limits, as the Fields prop declares them. */
export function fieldTextLimits(
  schema: PropSchema | undefined
): FieldTextLimits {
  const item = schema?.item;
  if (typeof item !== "object" || item === null || Array.isArray(item)) {
    return {};
  }
  const fields = item as Readonly<Record<string, PropSchema | undefined>>;
  return {
    label: declaredTextLimit(fields.label),
    // A list of texts declares the limit each of its texts is held to.
    option:
      fields.options === undefined
        ? undefined
        : declaredTextLimit({ ...fields.options, type: "text" }),
  };
}

/** The types that take a list of options. */
const CHOICE_TYPES: ReadonlySet<string> = new Set(["select", "radio"]);

/** Text, or `undefined` for anything else. */
function textOr(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/**
 * A stored list member as a field, every setting this control reads checked:
 * a stored array can hold anything, and a label that is not text must not
 * stop the Fields from being drawn.
 */
function asSpec(value: unknown): FormFieldSpec {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return {};
  }
  const field: Record<string, unknown> = {
    ...(value as Record<string, unknown>),
  };
  // A setting of a shape this control cannot read is left out of the field
  // it draws, and so out of what it writes back.
  for (const key of ["label", "name", "type"]) {
    if (field[key] !== undefined && textOr(field[key]) === undefined) {
      delete field[key];
    }
  }
  if (field.options !== undefined) {
    if (Array.isArray(field.options)) {
      field.options = field.options.filter(
        (option): option is string => typeof option === "string"
      );
    } else {
      delete field.options;
    }
  }
  return field;
}

/**
 * Where the open field is once the field at `from` moves to `to`: with it,
 * where it is the one moved, and one place along where the move crosses it.
 */
export function openAfterMove(
  open: number | null,
  from: number,
  to: number
): number | null {
  if (open === null) return null;
  if (open === from) return to;
  if (from < open && open <= to) return open - 1;
  if (to <= open && open < from) return open + 1;
  return open;
}

/** The label a new field starts with: "New field", else the first free "New field N". */
function newFieldLabel(list: readonly FormFieldSpec[]): string {
  const taken = new Set(list.map(field => (field.label ?? "").trim()));
  if (!taken.has(NEW_FIELD)) return NEW_FIELD;
  let n = 2;
  while (taken.has(`${NEW_FIELD} ${String(n)}`)) n += 1;
  return `${NEW_FIELD} ${String(n)}`;
}

/** What a new field is called before the author names it. */
const NEW_FIELD = "New field";

/**
 * `list` with the name each field is sent under written into it: one made
 * from its label where it has none, and the name actually sent where the
 * stored one is not (taken by another field, kept by the receiver, too
 * long). Written, a field's key no longer depends on its label or its
 * place, as the block's own upgrade writes it.
 */
function withNames(list: readonly FormFieldSpec[]): FormFieldSpec[] {
  const sent = formFields({ fields: list });
  return list.map((field, index) => {
    const name = sent[index]?.name;
    return name === undefined || field.name === name
      ? field
      : { ...field, name };
  });
}

/** `list` with the member at `from` moved to `to`. */
export function moved<T>(list: readonly T[], from: number, to: number): T[] {
  const next = [...list];
  const [taken] = next.splice(from, 1);
  if (taken === undefined) return [...list];
  next.splice(Math.max(0, Math.min(to, next.length)), 0, taken);
  return next;
}

/**
 * A text box that commits its draft on blur and on Enter. Given a limit, it
 * counts the draft near it and says under the box when it is over, cutting
 * nothing: the field's own refusal, before the page's save makes it.
 */
function DraftInput({
  id,
  value,
  placeholder,
  disabled,
  label,
  max,
  name,
  onCommit,
}: {
  id: string;
  value: string;
  placeholder?: string;
  disabled: boolean;
  /** Its accessible name, where no visible label names it. */
  label?: string;
  /** The most characters the text may hold, when the block declares one. */
  max?: number | undefined;
  /** What the refusal calls the text: its visible label or its name. */
  name?: string;
  onCommit: (next: string) => void;
}): React.JSX.Element {
  const [draft, setDraft] = useStoredDraft(value);
  // The field's text held to its limit, read as the panel reads a prop's.
  const limited = useLimitedField({
    id,
    name: name ?? label ?? "",
    schema: max === undefined ? undefined : { type: "text", maxLength: max },
    text: draft,
  });
  const send = () => {
    if (draft !== value) onCommit(draft);
  };
  return (
    <>
      <Input
        id={id}
        value={draft}
        disabled={disabled}
        {...(placeholder === undefined ? {} : { placeholder })}
        {...(label === undefined ? {} : { "aria-label": label })}
        {...limited.inputProps}
        onChange={event => setDraft(event.target.value)}
        onBlur={send}
        onKeyDown={event => {
          if (event.key === "Enter") {
            event.preventDefault();
            send();
          }
        }}
      />
      {limited.notes}
    </>
  );
}

/** A Dropdown's or a Choice's options: one box each, removable, and "+ Add option". */
function OptionsEditor({
  id,
  options,
  disabled,
  max,
  onChange,
}: {
  id: string;
  options: readonly string[];
  disabled: boolean;
  /** The most characters each option may hold, when the block declares one. */
  max: number | undefined;
  onChange: (next: string[]) => void;
}): React.JSX.Element {
  return (
    <div
      className="nx-form-fields__options"
      role="group"
      aria-labelledby={`${id}-label`}
    >
      <p className="nx-inspector__field-name" id={`${id}-label`}>
        Options
      </p>
      {options.map((option, index) => (
        <div key={index} className="nx-form-fields__option">
          {/* The box and its count stacked, beside the option's Remove. */}
          <div className="nx-form-fields__option-text">
            <DraftInput
              id={`${id}-${index}`}
              value={option}
              disabled={disabled}
              label={`Option ${index + 1}`}
              max={max}
              onCommit={next =>
                onChange(
                  options.map((each, at) => (at === index ? next : each))
                )
              }
            />
          </div>
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            disabled={disabled}
            aria-label={`Remove option ${index + 1}`}
            onClick={() => onChange(options.filter((_, at) => at !== index))}
          >
            <X aria-hidden="true" />
          </Button>
        </div>
      ))}
      <Button
        type="button"
        size="sm"
        variant="ghost"
        className="nx-form-fields__add"
        disabled={disabled}
        onClick={() => onChange([...options, `Option ${options.length + 1}`])}
      >
        + Add option
      </Button>
    </div>
  );
}

/** One field opened: its label, type, Required, options and sent name. */
function FieldEditor({
  id,
  field,
  sentName,
  types,
  limits,
  disabled,
  onChange,
}: {
  id: string;
  field: FormFieldSpec;
  types: readonly FieldTypeChoice[];
  limits: FieldTextLimits;
  /** The name its answer is sent under now, made or written. */
  sentName: string;
  disabled: boolean;
  onChange: (next: FormFieldSpec) => void;
}): React.JSX.Element {
  const type = field.type ?? "text";
  const set = (patch: Partial<FormFieldSpec>) => {
    const next: Record<string, unknown> = { ...field, ...patch };
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined || value === "") delete next[key];
    }
    onChange(next);
  };
  return (
    <div className="nx-form-fields__editor">
      <FieldRow label="Label" htmlFor={`${id}-label`}>
        <DraftInput
          id={`${id}-label`}
          value={field.label ?? ""}
          disabled={disabled}
          max={limits.label}
          name="Label"
          onCommit={label => set({ label })}
        />
      </FieldRow>
      <FieldRow label="Field type" htmlFor={`${id}-type`}>
        <Select
          value={type}
          disabled={disabled}
          onValueChange={next =>
            set({
              type: next,
              // A new Dropdown or Choice starts with options to edit.
              ...(CHOICE_TYPES.has(next) && (field.options ?? []).length === 0
                ? { options: ["Option 1", "Option 2"] }
                : {}),
            })
          }
        >
          <SelectTrigger id={`${id}-type`}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {types.map(option => (
              <SelectItem key={option.value} value={option.value}>
                {option.words}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </FieldRow>
      <FieldRow label="Required" htmlFor={`${id}-required`}>
        <Switch
          id={`${id}-required`}
          checked={field.required === true}
          disabled={disabled}
          onCheckedChange={required => set({ required: required || undefined })}
        />
      </FieldRow>
      {CHOICE_TYPES.has(type) ? (
        <OptionsEditor
          id={`${id}-options`}
          options={field.options ?? []}
          disabled={disabled}
          max={limits.option}
          onChange={options => set({ options })}
        />
      ) : null}
      <details className="nx-form-fields__advanced">
        <summary>
          <ChevronDown aria-hidden="true" />
          Advanced
        </summary>
        <FieldRow
          type="above"
          label="Name sent with the form"
          htmlFor={`${id}-name`}
        >
          <DraftInput
            id={`${id}-name`}
            value={field.name ?? ""}
            placeholder={sentName}
            disabled={disabled}
            onCommit={name => set({ name: name.trim() })}
          />
          <p className="nx-inspector__note">
            Answers are sent under this name. It stays the same when the label
            changes.
          </p>
        </FieldRow>
      </details>
    </div>
  );
}

/**
 * The Fields list. `value` is the block's stored `fields`; `onCommit` writes
 * the whole list.
 */
export function FormFieldsControl({
  id,
  value,
  types,
  limits = {},
  disabled,
  onCommit,
}: {
  id: string;
  value: unknown;
  /** The field types the block offers, read from its declaration. */
  types: readonly FieldTypeChoice[];
  /** The limits the block declares on a field's Label and Options. */
  limits?: FieldTextLimits;
  disabled: boolean;
  onCommit: (next: FormFieldSpec[]) => void;
}): React.JSX.Element {
  // As stored, which is what the rows show.
  const stored = React.useMemo(
    () => (Array.isArray(value) ? value.map(asSpec) : []),
    [value]
  );
  // What every change starts from: each field stored without a name given
  // the name it is sent under now, so the change cannot move its key.
  const list = React.useMemo(() => withNames(stored), [stored]);
  // Every change written with each field named, a new one or one whose name
  // was cleared given the name made from its label there and then.
  const commit = (next: readonly FormFieldSpec[]) => onCommit(withNames(next));
  // The names each field's answer is sent under, as the block sends them.
  const names = React.useMemo(
    () => formFields({ fields: list }).map(field => field.name),
    [list]
  );
  const full = list.length >= FORM_MAX_FIELDS;
  const [open, setOpen] = React.useState<number | null>(null);
  const [dragged, setDragged] = React.useState<number | null>(null);
  const [said, setSaid] = React.useState("");
  const grips = React.useRef<Array<HTMLButtonElement | null>>([]);

  const titleOf = (field: FormFieldSpec, index: number): string =>
    (field.label ?? "").trim() || names[index] || `Field ${index + 1}`;

  const move = (from: number, to: number, focus: boolean) => {
    if (to < 0 || to >= list.length || from === to) return;
    const field = list[from];
    commit(moved(list, from, to));
    setOpen(current => openAfterMove(current, from, to));
    setSaid(
      `${titleOf(field ?? {}, from)} moved to position ${to + 1} of ${list.length}.`
    );
    if (focus) requestAnimationFrame(() => grips.current[to]?.focus());
  };

  return (
    <div className="nx-form-fields" data-content-control="form-fields">
      <ol className="nx-form-fields__rows" aria-label="Fields">
        {list.map((field, index) => {
          const title = titleOf(field, index);
          const isOpen = open === index;
          const type =
            types.find(choice => choice.value === (field.type ?? "text"))
              ?.words ?? "Text";
          return (
            <li
              // Positions identify a field: a list holds no ids.
              key={index}
              className="nx-form-fields__row"
              data-open={isOpen ? "" : undefined}
              data-dragged={dragged === index ? "" : undefined}
              onDragOver={event => {
                if (dragged === null) return;
                event.preventDefault();
                event.dataTransfer.dropEffect = "move";
              }}
              onDrop={event => {
                event.preventDefault();
                if (dragged !== null) move(dragged, index, false);
                setDragged(null);
              }}
            >
              <div className="nx-form-fields__head">
                <button
                  ref={element => {
                    grips.current[index] = element;
                  }}
                  type="button"
                  className="nx-form-fields__grip"
                  draggable={!disabled}
                  disabled={disabled}
                  aria-label={`Move ${title}`}
                  aria-describedby={`${id}-grip-help`}
                  onDragStart={event => {
                    setDragged(index);
                    event.dataTransfer.effectAllowed = "move";
                    event.dataTransfer.setData("text/plain", String(index));
                  }}
                  onDragEnd={() => setDragged(null)}
                  onKeyDown={event => {
                    if (event.key === "ArrowUp") {
                      event.preventDefault();
                      move(index, index - 1, true);
                    } else if (event.key === "ArrowDown") {
                      event.preventDefault();
                      move(index, index + 1, true);
                    }
                  }}
                >
                  <GripVertical aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="nx-form-fields__title"
                  aria-expanded={isOpen}
                  aria-controls={`${id}-${index}-editor`}
                  onClick={() => setOpen(isOpen ? null : index)}
                >
                  {/* Cut with "…" where the row is too narrow, whole on
                      hover; in its own writing direction, so a label in
                      Urdu reads right to left in a left-to-right panel. */}
                  <span
                    className="nx-form-fields__label"
                    dir="auto"
                    title={title}
                  >
                    {title}
                    {field.required === true ? (
                      <>
                        <span aria-hidden="true"> *</span>
                        <span className="nx-sr-only">, required</span>
                      </>
                    ) : null}
                  </span>
                  <span className="nx-form-fields__type">{type}</span>
                </button>
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  className="nx-form-fields__remove"
                  disabled={disabled}
                  aria-label={`Remove ${title}`}
                  onClick={() => {
                    commit(list.filter((_, at) => at !== index));
                    setOpen(null);
                  }}
                >
                  <Trash2 aria-hidden="true" />
                </Button>
              </div>
              {isOpen ? (
                <div id={`${id}-${index}-editor`}>
                  <FieldEditor
                    id={`${id}-${index}`}
                    field={field}
                    sentName={names[index] ?? ""}
                    types={types}
                    limits={limits}
                    disabled={disabled}
                    onChange={next =>
                      commit(
                        list.map((each, at) => (at === index ? next : each))
                      )
                    }
                  />
                </div>
              ) : null}
            </li>
          );
        })}
      </ol>
      <p className="nx-sr-only" id={`${id}-grip-help`}>
        Drag to reorder, or press the up and down arrow keys.
      </p>
      <p className="nx-sr-only" role="status" aria-live="polite">
        {said}
      </p>
      <div className="nx-form-fields__add-row">
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="nx-form-fields__add"
          // No field past the most a form draws, and the reason beside it.
          disabled={disabled || full}
          aria-describedby={full ? `${id}-full` : undefined}
          onClick={() => {
            commit([...list, { label: newFieldLabel(list), type: "text" }]);
            setOpen(list.length);
          }}
        >
          + Add field
        </Button>
        {full ? (
          <p className="nx-inspector__note" id={`${id}-full`}>
            {`A form holds up to ${String(FORM_MAX_FIELDS)} fields.`}
          </p>
        ) : null}
      </div>
    </div>
  );
}
