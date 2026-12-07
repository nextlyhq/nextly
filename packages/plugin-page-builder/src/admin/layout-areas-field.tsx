"use client";

/**
 * A header & footer's admin form control for its stored `areas`: a "Header"
 * picker and a "Footer" picker, in place of a list of rows an author would
 * have to fill with an area and a component each.
 *
 * Only the presentation changes. Each choice is written into the stored rows
 * through the one rule a set's own screen uses (`withArea`, `withoutArea`),
 * so a row keeps its id and place, the other rows stay as stored, and the
 * API, the transfer and every reader see the same shape as before. The
 * pickers are the ones the set's own screen draws, with their pictures, so
 * both places offer the same choices in the same words.
 *
 * @module admin/layout-areas-field
 */
import { HEADER_FOOTER_WORDS } from "@nextlyhq/builder";
import { Label } from "@nextlyhq/ui";
import { useCallback, useId, useRef, type JSX } from "react";
import {
  get,
  useController,
  useFormState,
  type Control,
  type FieldValues,
  type Path,
} from "react-hook-form";

import { LAYOUT_AREAS, type LayoutArea } from "../collections/areas";
import {
  areaComponentOf,
  areaRowsOf,
  withArea,
  withoutArea,
} from "../layout-area-rows";

import { SetAreaPicker } from "./editor/header-footer/set-area-picker";

export interface LayoutAreasFieldProps<
  TFieldValues extends FieldValues = FieldValues,
> {
  /** Field path this control reads and writes: the stored `areas`. */
  name: Path<TFieldValues>;
  /** React Hook Form control the entry form owns. */
  control: Control<TFieldValues>;
  /** The document is being read, not edited. */
  readOnly?: boolean;
  /** The field is unavailable: no permission, or a form mid-submit. */
  disabled?: boolean;
}

/** What each picker is called: the glossary's names for the two parts. */
const PICKER_LABELS: Readonly<Record<LayoutArea, string>> = {
  header: HEADER_FOOTER_WORDS.header,
  footer: HEADER_FOOTER_WORDS.footer,
};

export function LayoutAreasField<TFieldValues extends FieldValues>({
  name,
  control,
  readOnly = false,
  disabled = false,
}: LayoutAreasFieldProps<TFieldValues>): JSX.Element {
  const areas = useController({ control, name });
  const rows = areaRowsOf(areas.field.value);
  // The rows as they stand when a choice is applied, so two choices made
  // before the form renders again each keep the other's.
  const latestRows = useRef(rows);
  latestRows.current = rows;
  const { onChange } = areas.field;
  const chooseFor = useCallback(
    (area: LayoutArea) => (component: string | null) => {
      const next =
        component === null
          ? withoutArea(latestRows.current, area)
          : withArea(latestRows.current, area, component);
      latestRows.current = next;
      onChange(next);
    },
    [onChange]
  );
  // Read beneath the field, not at it: a refusal names a row's component
  // (`areas[1].component`), which the field's own state, matched to its
  // name exactly, is not told of.
  const { errors } = useFormState({ control, name });
  const refused: unknown = get(errors, name);
  return (
    <div className="grid gap-4">
      {LAYOUT_AREAS.map(area => (
        <AreaPicker
          key={area}
          area={area}
          value={areaComponentOf(rows, area)}
          onChoose={chooseFor(area)}
          disabled={readOnly || disabled}
          refusal={rowRefusal(
            refused,
            rows.findIndex(row => row.area === area)
          )}
        />
      ))}
    </div>
  );
}

/**
 * The reason a save refused the row at `index`, as the form holds it: the
 * server names the row by its index and the part of it refused
 * (`areas[1].component`, `areas[1].area`), and the form keeps that error
 * under the row. Its component's reason first, then its area's.
 */
function rowRefusal(error: unknown, index: number): string | undefined {
  if (index < 0 || !Array.isArray(error)) return undefined;
  const row: unknown = error[index];
  if (typeof row !== "object" || row === null) return undefined;
  const parts = row as { component?: unknown; area?: unknown };
  return messageOf(parts.component) ?? messageOf(parts.area);
}

/** A form error's message, where `error` is one that holds a message. */
function messageOf(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const message: unknown = (error as { message?: unknown }).message;
  return typeof message === "string" && message !== "" ? message : undefined;
}

/** One part's label and picker, with a refusal of its choice under it. */
function AreaPicker({
  area,
  value,
  onChoose,
  disabled,
  refusal,
}: {
  area: LayoutArea;
  value: string | undefined;
  onChoose: (component: string | null) => void;
  disabled: boolean;
  refusal: string | undefined;
}): JSX.Element {
  const id = useId();
  const errorId = `${id}-error`;
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{PICKER_LABELS[area]}</Label>
      <SetAreaPicker
        area={area}
        id={id}
        value={value}
        onChoose={onChoose}
        disabled={disabled}
        {...(refusal === undefined ? {} : { errorId })}
      />
      {refusal === undefined ? null : (
        <p id={errorId} role="alert" className="m-0 text-xs text-destructive">
          {refusal}
        </p>
      )}
    </div>
  );
}
