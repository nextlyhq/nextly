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

import type { JSX } from "react";

import { useFieldTypeLabel } from "@admin/lib/builder/field-type-label";
import { rememberPreference } from "@admin/lib/device-memory/device-memory";

import type { BuilderField } from "../types";

const STORAGE_KEY = "builder.showSystemInternals";
const INTERNAL_NAMES = ["id", "createdAt", "updatedAt"] as const;

type Props = {
  /** The system fields actually present in builder.fields (typically title + slug). */
  systemFields: readonly BuilderField[];
  onSetVisible: (next: boolean) => void;
};

export function SystemFieldsRow({
  systemFields,
  onSetVisible,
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
            <SystemChip key={f.id} name={f.name} type={f.type} />
          ))}
          {INTERNAL_NAMES.map(n => (
            <SystemChip key={n} name={n} type="" />
          ))}
        </div>
      </div>
    </div>
  );
}

function SystemChip({ name, type }: { name: string; type: string }) {
  // The chip names the type by its plain name, as the picker does; the
  // internal names (no type) show the name alone.
  const typeLabel = useFieldTypeLabel()(type);
  return (
    <div
      data-row-id={`system-${name}`}
      // Why: cursor-default + no onClick so the chip reads as
      // informational, not actionable.
      className="inline-flex items-center gap-1.5 px-2 py-1 rounded-md border border-dashed border-border bg-muted/30 text-xs text-muted-foreground cursor-default"
    >
      <span className="font-medium">{name}</span>
      {/* At the chip's own text colour: dimmed further it read below 4.5:1. */}
      {type && <span>{typeLabel}</span>}
    </div>
  );
}
