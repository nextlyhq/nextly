// Why: PR D introduced a single compact horizontal row labeled "System
// Fields" containing all 5 reserved names. PR G (feedback 2) wraps the
// chips in a bordered dashed box with an alert-style "Hide" button
// positioned top-right inside the box. The "Show / Hide system fields"
// pref still lives in localStorage and stays in sync with the
// BuilderSettingsModal switch via the existing
// `builder:show-system-fields` window event.
//
// Caller (BuilderFieldList) owns the localStorage state + window-event
// listener; this component just renders what it's told and emits an
// onSetVisible(false) callback when the user clicks Hide. The button
// also broadcasts via the window event so the Settings modal switch
// reflects the change without a refresh.
//
// All 5 names always render together (PR G dropped the partial "show
// 3 internals only" state). When the user wants the box back, they
// re-enable it from the Settings modal.
//
// The entity's built-in fields (`systemFields`: a title and a slug) are
// buttons that open their settings, as a row of the outline does, since the
// outline does not draw them: shown read-only there, except a collection
// title's Unique. The internal names (id, createdAt, updatedAt) have no
// settings to open, so they stay plain labels.

import type { JSX } from "react";

import { useFieldTypeLabel } from "@admin/lib/builder/field-type-label";
import { rememberPreference } from "@admin/lib/device-memory/device-memory";
import { cn } from "@admin/lib/utils";

import type { BuilderField } from "../types";

const STORAGE_KEY = "builder.showSystemInternals";
const INTERNAL_NAMES = ["id", "createdAt", "updatedAt"] as const;

type Props = {
  /** The system fields actually present in builder.fields (typically title + slug). */
  systemFields: readonly BuilderField[];
  onSetVisible: (next: boolean) => void;
  /** Open a built-in field's settings, as selecting an outline row does. */
  onSelect: (fieldId: string) => void;
  /** The field whose settings are open, if any: its chip is shown selected. */
  selectedId: string | null;
};

export function SystemFieldsRow({
  systemFields,
  onSetVisible,
  onSelect,
  selectedId,
}: Props): JSX.Element {
  const handleHide = () => {
    onSetVisible(false);
    if (typeof window !== "undefined") {
      // Kept through the device memory, which guards storage that throws
      // and keeps nothing where the site turned remembering off.
      rememberPreference(STORAGE_KEY, "false");
      window.dispatchEvent(
        new CustomEvent("builder:show-system-fields", { detail: false })
      );
    }
  };

  return (
    <div className="space-y-1">
      {/* PR G: label sits OUTSIDE the box per feedback 2. */}
      <div className="text-xs uppercase tracking-wider text-muted-foreground">
        System fields
      </div>

      {/* PR G: dashed bordered box containing all 5 chips + alert-style
          Hide button positioned top-right inside the box. */}
      <div className="relative border border-dashed border-border bg-card rounded-md p-3">
        <button
          type="button"
          onClick={handleHide}
          // At least 24px tall, the smallest pointer target the admin draws.
          className="absolute top-1/2 -translate-y-1/2 right-2 inline-flex min-h-6 items-center text-xs text-muted-foreground hover:text-foreground hover-subtle-row px-1.5 rounded-sm cursor-pointer"
          title="Hide system fields. Re-enable from Settings."
        >
          Hide
        </button>

        <div className="flex flex-wrap gap-1.5 pr-12">
          {systemFields.map(f => (
            <BuiltInFieldChip
              key={f.id}
              field={f}
              selected={f.id === selectedId}
              onSelect={onSelect}
            />
          ))}
          {INTERNAL_NAMES.map(n => (
            <SystemChip key={n} name={n} />
          ))}
        </div>
      </div>
    </div>
  );
}

/** What every chip looks like, a label or a button. */
const CHIP_CLASS =
  "inline-flex items-center gap-1.5 px-2 py-1 rounded-md border border-dashed border-border bg-muted/30 text-xs text-muted-foreground";

/** A chip's text: the name, then the type by its plain name, as the picker names it. */
function ChipText({ name, type }: { name: string; type: string }) {
  const typeLabel = useFieldTypeLabel()(type);
  return (
    <>
      <span className="font-medium">{name}</span>
      {/* At the chip's own text colour: dimmed further it read below 4.5:1. */}
      {type && <span>{typeLabel}</span>}
    </>
  );
}

/** An internal name: no settings to open, so a plain label, not a control, and no type shown. */
function SystemChip({ name }: { name: string }) {
  return (
    <div
      data-row-id={`system-${name}`}
      className={cn(CHIP_CLASS, "cursor-default")}
    >
      <ChipText name={name} type="" />
    </div>
  );
}

/**
 * A built-in field: a button that opens its settings, keyboard reachable with the focus ring the
 * outline's rows show, and shown selected, as a selected row is, while its settings are open.
 */
function BuiltInFieldChip({
  field,
  selected,
  onSelect,
}: {
  field: BuilderField;
  selected: boolean;
  onSelect: (fieldId: string) => void;
}) {
  return (
    <button
      type="button"
      data-row-id={`system-${field.name}`}
      // What the settings drawer focuses as it closes (`focusFieldRow`).
      data-field-id={field.id}
      data-selected={selected ? "true" : undefined}
      // Named by the field's name, the text a spoken command says; the type the chip also shows is
      // left out, as a capitalised type mid-name would break the Builder's sentence case.
      aria-label={`Open settings for ${field.name}`}
      // Open while its settings are: said to a screen reader, not by colour alone.
      aria-expanded={selected}
      onClick={() => onSelect(field.id)}
      // At least 24px tall, the smallest pointer target the admin draws.
      className={cn(
        CHIP_CLASS,
        "min-h-6 cursor-pointer hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        selected
          ? "bg-info-surface text-foreground ring-1 ring-inset ring-info-solid"
          : "hover:bg-accent/50"
      )}
    >
      <ChipText name={field.name} type={field.type} />
    </button>
  );
}
