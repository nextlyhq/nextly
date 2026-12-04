// The General tab, laid out as the agreed board draws it: the settings that
// make a field its type first, then what every field has: Label; Name in the
// database and API; Help text; Required, as a card saying what it stops; Width
// in the form, as one row of buttons; and the default value.
//
// A field's name follows its label only until the field is first saved. After
// that the name is its column and API key, so relabelling it must not rename
// it; renaming is a deliberate act, not a side effect of a cosmetic edit. A
// surface may also fix the name outright (a saved user field's), in which case
// the input is disabled and says why. System fields (title, slug) keep their
// name whatever the surface says, and read-only disables every input so a
// code-first entity can be inspected but not changed.
import { Input, Label, Switch, Textarea } from "@nextlyhq/ui";
import {
  Item as RadioItem,
  Root as RadioRoot,
} from "@radix-ui/react-radio-group";
import type { JSX, ReactNode } from "react";
import { useId } from "react";

import {
  FIELD_WIDTH_OPTIONS,
  type BuilderField,
  type FieldWidth,
} from "@admin/components/features/schema-builder/types";
import { toSnakeName } from "@admin/lib/builder";
import { cn } from "@admin/lib/utils";

import {
  NEUTRAL_FIELD_SETTINGS_WORDS,
  type FieldSettingsWords,
} from "../types";

import { DefaultValueField } from "./DefaultValueField";
import { DRAWER_CONTROL } from "./drawer-control";

type Props = {
  field: BuilderField;
  readOnly?: boolean;
  onChange: (next: BuilderField) => void;
  /** Whether the field has been saved; a saved field's name no longer follows its label. */
  saved?: boolean;
  /** Why the field's name cannot be saved, or `null`; shown beside the name. */
  checkName?: (name: string) => string | null;
  /** The name a label gives a field. */
  deriveName?: (label: string) => string;
  /** Why the surface fixes the name, when it does. */
  nameFixedReason?: string;
  /** The surface's words for who fills the field in, and where. */
  words?: FieldSettingsWords;
  /** Drawn beside the name: the host's way to rename a saved field. */
  nameAction?: ReactNode;
  /** The type's defining settings, drawn before everything else. */
  defining?: ReactNode;
  /** What the defining settings are called, as a group ("Dropdown settings"). */
  definingLabel?: string;
  /** Whether Width is offered; the surface decides. */
  width?: boolean;
  /**
   * Whether Default value is drawn; false where the type's defining settings
   * set the default themselves.
   */
  defaultValue?: boolean;
  /** Drawn after the common settings: the type's and the surface's own. */
  children?: ReactNode;
};

/**
 * The name a field has after its label is edited. It follows the label while
 * it is still the one the label gave it, under the surface's derivation or,
 * on a snake-case surface, the one before punctuation runs collapsed,
 * compared exactly so a
 * hand-written name is never taken for a derived one. A saved field's name,
 * or one the field may not change, never follows, whatever it looks like.
 */
function nameAfterRelabel(
  field: Pick<BuilderField, "name" | "label">,
  label: string,
  {
    saved,
    nameLocked,
    deriveName,
  }: {
    saved: boolean;
    nameLocked: boolean;
    deriveName: (label: string) => string;
  }
): string {
  if (saved || nameLocked) return field.name;
  // The earlier rule is snake case's own, so only a surface naming fields in
  // snake case can have minted a name under it; elsewhere such a name was
  // typed by hand.
  const derived =
    field.name === deriveName(field.label) ||
    (deriveName === toSnakeName &&
      field.name === toSnakeName(field.label, "pre-collapse"));
  return !field.name || derived ? deriveName(label) : field.name;
}

/** What the name's help line says: why it is fixed, or when it follows. */
function nameHelpText(saved: boolean, nameFixedReason?: string): string {
  if (nameFixedReason !== undefined) return nameFixedReason;
  return saved
    ? "Its column and API key. Editing the label never changes it."
    : "Its column and API key. Follows the label until the field is saved.";
}

export function GeneralTab({
  field,
  readOnly = false,
  onChange,
  saved = false,
  checkName,
  deriveName = toSnakeName,
  nameFixedReason,
  words = NEUTRAL_FIELD_SETTINGS_WORDS,
  nameAction,
  defining,
  definingLabel,
  width = true,
  defaultValue = true,
  children,
}: Props): JSX.Element {
  const set = <K extends keyof BuilderField>(key: K, value: BuilderField[K]) =>
    onChange({ ...field, [key]: value });

  const setValidation = (
    next: Partial<NonNullable<BuilderField["validation"]>>
  ) =>
    onChange({
      ...field,
      validation: { ...field.validation, ...next },
    });

  const setAdmin = (next: Partial<NonNullable<BuilderField["admin"]>>) =>
    onChange({ ...field, admin: { ...field.admin, ...next } });

  return (
    <div className="space-y-4">
      {defining && (
        <div role="group" aria-label={definingLabel} className="space-y-2">
          {defining}
        </div>
      )}

      <LabelAndName
        field={field}
        readOnly={readOnly}
        saved={saved}
        checkName={checkName}
        deriveName={deriveName}
        nameFixedReason={nameFixedReason}
        labelHelp={words.labelHelp}
        nameAction={nameAction}
        onChange={onChange}
      />

      <div className="space-y-1">
        <Label htmlFor="field-description">Help text</Label>
        {/* One line high, as the board draws it, but a text area: help text
            may hold line breaks, which a single-line input would drop. */}
        <Textarea
          id="field-description"
          rows={1}
          className={cn("min-h-9 resize-y", DRAWER_CONTROL)}
          placeholder="Shown under the field"
          value={field.admin?.description ?? ""}
          disabled={readOnly}
          onChange={e => setAdmin({ description: e.target.value })}
        />
      </div>

      <RequiredCard
        checked={field.validation?.required === true}
        readOnly={readOnly}
        help={words.requiredHelp}
        onChange={required => setValidation({ required })}
      />

      {width && (
        <WidthChoice
          value={field.admin?.width ?? "100%"}
          readOnly={readOnly}
          onChange={next => setAdmin({ width: next })}
        />
      )}

      {defaultValue && (
        <DefaultValueField
          field={field}
          readOnly={readOnly}
          help={words.defaultValueHelp}
          onChange={v => {
            if (v === null) {
              const { defaultValue: _drop, ...rest } = field;
              void _drop;
              onChange(rest);
            } else {
              set("defaultValue", v);
            }
          }}
        />
      )}

      {children}
    </div>
  );
}

/** The ids an input is described by, the ones not shown left out. */
function idList(ids: readonly (string | false)[]): string {
  return ids.filter(Boolean).join(" ");
}

/** Why the name cannot be saved, under it, when it cannot. */
function NameProblem({
  id,
  problem,
}: {
  id: string;
  problem: string | null;
}): JSX.Element | null {
  if (problem === null) return null;
  return (
    <p id={id} role="alert" className="text-xs text-destructive">
      {problem}
    </p>
  );
}

/** The label, and the name it gives the field in the database and API. */
function LabelAndName({
  field,
  readOnly,
  saved,
  checkName,
  deriveName,
  nameFixedReason,
  labelHelp,
  nameAction,
  onChange,
}: {
  field: BuilderField;
  readOnly: boolean;
  saved: boolean;
  checkName?: (name: string) => string | null;
  deriveName: (label: string) => string;
  nameFixedReason?: string;
  labelHelp: string;
  nameAction?: ReactNode;
  onChange: (next: BuilderField) => void;
}): JSX.Element {
  const nameHelpId = useId();
  const problemId = useId();
  // System fields (title, slug) keep their name whatever the surface says.
  const nameDisabled =
    readOnly || field.isSystem === true || nameFixedReason !== undefined;
  // A read-only or built-in field's name is not judged here. Every other name is, typed, followed
  // from the label, or fixed by the surface: a fixed name the save will refuse where it now sits
  // (its container renamed, say) still says why, which the surface's check alone decides.
  const problem =
    readOnly || field.isSystem === true || !checkName
      ? null
      : checkName(field.name);
  const describedBy = idList([nameHelpId, problem !== null && problemId]);

  return (
    <>
      <div className="space-y-1">
        <Label htmlFor="field-label">Label</Label>
        <Input
          id="field-label"
          className={DRAWER_CONTROL}
          value={field.label}
          disabled={readOnly}
          onChange={e =>
            onChange({
              ...field,
              label: e.target.value,
              name: nameAfterRelabel(field, e.target.value, {
                saved,
                nameLocked: nameDisabled,
                deriveName,
              }),
            })
          }
        />
        {/* Optional: a field with no label is named by its name made
              readable, so a blank label is not a mistake. Who reads it, and
              where, is the surface's to say. */}
        <p className="text-xs text-muted-foreground">{labelHelp}</p>
      </div>

      <div className="space-y-1">
        <Label htmlFor="field-name">
          Name in the database and API
          {/* Marked where it can be typed: a field cannot be kept without a
                name, which the problem below says the moment it is empty. In
                the entry form's own required mark, hidden from the accessible
                name; the input's `required` says it to assistive technology. */}
          {!nameDisabled && (
            <span className="text-danger-text ml-1" aria-hidden="true">
              *
            </span>
          )}
        </Label>
        {/* The host's Rename… sits beside the name it changes. */}
        <div className="flex items-center gap-2">
          <Input
            id="field-name"
            // A fixed name is drawn as the board draws it, full-strength text
            // on the muted surface, rather than faded to half: it is read, so
            // it keeps 4.5:1 in both schemes.
            className={cn(
              "min-w-0 flex-1 font-mono disabled:bg-muted disabled:text-foreground disabled:opacity-100",
              DRAWER_CONTROL
            )}
            required={!nameDisabled}
            value={field.name}
            disabled={nameDisabled}
            aria-invalid={problem !== null}
            aria-describedby={describedBy}
            onChange={e => onChange({ ...field, name: e.target.value })}
          />
          {nameAction}
        </div>
        <p id={nameHelpId} className="text-xs text-muted-foreground">
          {nameHelpText(saved, nameFixedReason)}
        </p>
        <NameProblem id={problemId} problem={problem} />
      </div>
    </>
  );
}

/** Required, as a card saying what it stops, with its switch. */
function RequiredCard({
  checked,
  readOnly,
  help,
  onChange,
}: {
  checked: boolean;
  readOnly: boolean;
  help: string;
  onChange: (required: boolean) => void;
}): JSX.Element {
  const labelId = useId();
  const helpId = useId();
  return (
    <div className="flex items-center justify-between gap-3 rounded-md border border-border px-3 py-2.5">
      <div className="min-w-0">
        <div id={labelId} className="text-sm font-semibold">
          Required
        </div>
        <div id={helpId} className="text-xs text-muted-foreground">
          {help}
        </div>
      </div>
      <Switch
        aria-labelledby={labelId}
        aria-describedby={helpId}
        checked={checked}
        disabled={readOnly}
        onCheckedChange={onChange}
      />
    </div>
  );
}

/**
 * The field's width in the form: one row of buttons, one per width stored
 * schemas use, the chosen one filled. A radio group underneath, so the chosen
 * width is announced as chosen and the arrow keys move between widths.
 */
function WidthChoice({
  value,
  readOnly,
  onChange,
}: {
  value: FieldWidth;
  readOnly: boolean;
  onChange: (next: FieldWidth) => void;
}): JSX.Element {
  const id = useId();
  return (
    <div className="space-y-1">
      <Label id={`${id}-label`}>Width in the form</Label>
      <RadioRoot
        aria-labelledby={`${id}-label`}
        value={value}
        disabled={readOnly}
        orientation="horizontal"
        onValueChange={next => {
          const width = FIELD_WIDTH_OPTIONS.find(o => o.value === next);
          if (width) onChange(width.value);
        }}
        // The row's edge and the lines between its buttons at the controls'
        // 3:1 boundary colour, as a text box's.
        className="flex overflow-hidden rounded-md border border-control-border"
      >
        {FIELD_WIDTH_OPTIONS.map(option => (
          <RadioItem
            key={option.value}
            value={option.value}
            className="h-8 min-w-0 flex-1 border-r border-control-border text-xs font-medium text-foreground last:border-r-0 hover:bg-muted focus-visible:relative focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 data-[state=checked]:bg-primary data-[state=checked]:text-primary-foreground"
          >
            {option.label}
          </RadioItem>
        ))}
      </RadioRoot>
    </div>
  );
}
