// Why: Default Value was on the legacy FieldEditor/GeneralPanel and was
// dropped in the new FieldEditorSheet. Restoring it here as a focused
// component keeps GeneralTab readable and the per-type renderer matrix
// in one place.
import {
  Button,
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Textarea,
} from "@nextlyhq/ui";
import type { JSX } from "react";
import { useId, useMemo, useState } from "react";

import type { BuilderField } from "@admin/components/features/schema-builder/types";

import { NEUTRAL_FIELD_SETTINGS_WORDS } from "../types";

import { DRAWER_CONTROL } from "./drawer-control";

const TEXT_INPUT_TYPES = new Set([
  "text",
  "textarea",
  "richText",
  "email",
  "code",
  // An icon default is typed as its id (`lucide:star`); the schema's own
  // validation refuses any other shape when the field is saved.
  "icon",
]);

const PICKER_TYPES = new Set(["select", "radio"]);

const SUPPORTED_TYPES = new Set([
  ...TEXT_INPUT_TYPES,
  ...PICKER_TYPES,
  "number",
  "date",
  "checkbox",
  "json",
  "chips",
]);

/**
 * Whether this editor draws a default for the type: the one answer a surface
 * asks before adding a default control of its own for a type it skips.
 */
export function drawsDefaultFor(type: string): boolean {
  return SUPPORTED_TYPES.has(type);
}

type Value = string | number | boolean | null;

type Props = {
  field: BuilderField;
  readOnly?: boolean;
  onChange: (value: Value) => void;
  /** When the default is used, in the surface's words; the neutral line otherwise. */
  help?: string;
};

/**
 * Render the per-type Default Value editor. Returns null for types where
 * a default doesn't make sense (relationship, upload, password, container
 * types) or where the user hasn't set up the prerequisite (select/radio
 * with no options yet).
 */
export function DefaultValueField({
  field,
  readOnly = false,
  onChange,
  help = NEUTRAL_FIELD_SETTINGS_WORDS.defaultValueHelp,
}: Props): JSX.Element | null {
  const inputId = useId();

  if (!SUPPORTED_TYPES.has(field.type)) {
    return null;
  }

  // Why: dropdown with no options is meaningless; hide until user defines
  // options in the select/radio editor below.
  if (PICKER_TYPES.has(field.type) && (field.options ?? []).length === 0) {
    return null;
  }

  return (
    <div className="space-y-1">
      <Label htmlFor={inputId}>Default value</Label>
      {renderEditor({
        field,
        value: field.defaultValue ?? null,
        inputId,
        readOnly,
        onChange,
      })}
      <p className="text-xs text-muted-foreground">{help}</p>
      {PICKER_TYPES.has(field.type) && <StaleDefaultWarning field={field} />}
    </div>
  );
}

function renderEditor({
  field,
  value,
  inputId,
  readOnly,
  onChange,
}: {
  field: BuilderField;
  value: Value;
  inputId: string;
  readOnly: boolean;
  onChange: (value: Value) => void;
}) {
  if (TEXT_INPUT_TYPES.has(field.type)) {
    return (
      <Input
        className={DRAWER_CONTROL}
        id={inputId}
        value={value == null ? "" : String(value)}
        disabled={readOnly}
        placeholder={field.type === "icon" ? "lucide:star" : undefined}
        onChange={e => onChange(e.target.value === "" ? null : e.target.value)}
      />
    );
  }

  if (field.type === "number") {
    return (
      <Input
        className={DRAWER_CONTROL}
        id={inputId}
        type="number"
        value={value == null ? "" : String(value)}
        disabled={readOnly}
        onChange={e =>
          onChange(e.target.value === "" ? null : Number(e.target.value))
        }
      />
    );
  }

  if (field.type === "date") {
    const dateOnly = (() => {
      if (typeof value !== "string") return "";
      const d = new Date(value);
      return Number.isNaN(d.getTime()) ? "" : d.toISOString().split("T")[0];
    })();
    return (
      <Input
        className={DRAWER_CONTROL}
        id={inputId}
        type="date"
        value={dateOnly}
        disabled={readOnly}
        onChange={e =>
          onChange(
            e.target.value === "" ? null : `${e.target.value}T00:00:00.000Z`
          )
        }
      />
    );
  }

  if (field.type === "checkbox") {
    // Why: tri-state semantics (Q8 + brainstorm 2026-05-04 Option B).
    // The user explicitly chooses True / False / Unset. "Unset" maps
    // to onChange(null) so the parent strips the defaultValue key
    // entirely (no `defaultValue: null` literal in storage). Reading:
    // the selected radio is derived from value === true / false /
    // else.
    const selected: "true" | "false" | "unset" =
      value === true ? "true" : value === false ? "false" : "unset";
    return (
      <div
        role="radiogroup"
        aria-label="Default value"
        className="flex items-center gap-4"
      >
        <BoolRadio
          name={`${inputId}-bool`}
          label="True"
          value="true"
          selected={selected}
          disabled={readOnly}
          onSelect={() => onChange(true)}
        />
        <BoolRadio
          name={`${inputId}-bool`}
          label="False"
          value="false"
          selected={selected}
          disabled={readOnly}
          onSelect={() => onChange(false)}
        />
        <BoolRadio
          name={`${inputId}-bool`}
          label="Unset"
          value="unset"
          selected={selected}
          disabled={readOnly}
          onSelect={() => onChange(null)}
        />
      </div>
    );
  }

  if (PICKER_TYPES.has(field.type)) {
    return (
      <ChoiceDefault
        field={field}
        value={value}
        inputId={inputId}
        readOnly={readOnly}
        onChange={onChange}
      />
    );
  }

  if (field.type === "json") {
    return (
      <JsonEditor
        inputId={inputId}
        value={value}
        readOnly={readOnly}
        onChange={onChange}
      />
    );
  }

  if (field.type === "chips") {
    // Why: store the user's raw input verbatim. Earlier versions normalized
    // on every keystroke (split/trim/dedupe/join), which ate trailing
    // commas and made the input feel stuck. Runtime code that consumes the
    // default is responsible for splitting + trimming + deduping on read.
    const display = value == null ? "" : String(value);
    return (
      <Input
        className={DRAWER_CONTROL}
        id={inputId}
        placeholder="value1, value2, value3"
        value={display}
        disabled={readOnly}
        onChange={e => onChange(e.target.value === "" ? null : e.target.value)}
      />
    );
  }

  return null;
}

function JsonEditor({
  inputId,
  value,
  readOnly,
  onChange,
}: {
  inputId: string;
  value: Value;
  readOnly: boolean;
  onChange: (value: Value) => void;
}) {
  const [raw, setRaw] = useState(typeof value === "string" ? value : "");
  const [error, setError] = useState<string | null>(null);

  return (
    <>
      <Textarea
        className={DRAWER_CONTROL}
        id={inputId}
        rows={3}
        value={raw}
        disabled={readOnly}
        onChange={e => {
          const next = e.target.value;
          setRaw(next);
          if (next.trim() === "") {
            setError(null);
            onChange(null);
            return;
          }
          try {
            JSON.parse(next);
            setError(null);
            onChange(next);
          } catch (err) {
            setError((err as Error).message);
            // Persist the raw text so the user can keep editing; final
            // validation happens at save time.
            onChange(next);
          }
        }}
      />
      {error && (
        <p className="text-xs text-destructive">Invalid JSON: {error}</p>
      )}
    </>
  );
}

function BoolRadio({
  name,
  label,
  value,
  selected,
  disabled,
  onSelect,
}: {
  name: string;
  label: string;
  value: "true" | "false" | "unset";
  selected: "true" | "false" | "unset";
  disabled?: boolean;
  onSelect: () => void;
}) {
  // Why: native <input type="radio"> matches the test's
  // getByRole("radio", { name: ... }) lookup and gives us the right
  // a11y semantics for free. We don't introduce a new RadioGroup
  // primitive into the UI lib for this single use case.
  const id = `${name}-${value}`;
  return (
    <label
      htmlFor={id}
      className="flex items-center gap-1.5 text-sm cursor-pointer"
    >
      <input
        id={id}
        type="radio"
        name={name}
        value={value}
        checked={selected === value}
        disabled={disabled}
        onChange={() => !disabled && onSelect()}
        className="h-3.5 w-3.5 cursor-pointer disabled:cursor-not-allowed disabled:opacity-50"
      />
      <span className={disabled ? "text-muted-foreground" : ""}>{label}</span>
    </label>
  );
}

function StaleDefaultWarning({ field }: { field: BuilderField }) {
  const stale = useMemo(() => {
    const def = field.defaultValue;
    if (typeof def !== "string" || def === "") return false;
    return !(field.options ?? []).some(o => o.value === def);
  }, [field.defaultValue, field.options]);

  if (!stale) return null;

  return (
    <p className="text-xs text-warning-text">
      Default {`"${field.defaultValue}"`} no longer matches any option. It will
      be cleared on save.
    </p>
  );
}

/**
 * A choice field's default: one of its options, or none. "Clear default" sits
 * beside the list rather than in it: any value reserved inside the list for
 * "none" is one an option could also have.
 */
function ChoiceDefault({
  field,
  value,
  inputId,
  readOnly,
  onChange,
}: {
  field: BuilderField;
  value: Value | undefined;
  inputId: string;
  readOnly: boolean;
  onChange: (value: Value) => void;
}): JSX.Element {
  // Brand-new options start with value "" until a value is typed, which the
  // Select cannot hold, so they are left out until they have one.
  const opts = (field.options ?? []).filter(o => o.value !== "");
  const chosen = typeof value === "string" ? value : undefined;
  return (
    <div className="flex items-center gap-2">
      <Select
        // "" is Radix Select's own "nothing chosen", which shows the
        // placeholder again once the default is cleared.
        value={chosen ?? ""}
        disabled={readOnly}
        onValueChange={v => onChange(v)}
      >
        <SelectTrigger id={inputId} className={DRAWER_CONTROL}>
          <SelectValue placeholder="None" />
        </SelectTrigger>
        <SelectContent>
          {opts.map(o => (
            <SelectItem key={o.value} value={o.value}>
              {o.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {chosen !== undefined && !readOnly && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => onChange(null)}
        >
          Clear default
        </Button>
      )}
    </div>
  );
}
