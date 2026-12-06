// The Display tab: how the field is drawn in the record editor. Its
// placeholder where the type has a text box, whether it can be edited there,
// whether it is shown at all, then the type's own display settings (how a
// group is framed, how repeating rows are labelled).
//
// The Position setting is not offered: the record editor has one column, so a
// sidebar position would be stored and never drawn. Width is in General, with
// the settings every field has.
import { Input, Label, Switch } from "@nextlyhq/ui";
import type { FieldSurface } from "nextly/field-catalog";
import type { JSX, ReactNode } from "react";

import type { BuilderField } from "@admin/components/features/schema-builder/types";

import { hasPlaceholder } from "../placeholder-types";
import { NEUTRAL_FIELD_SETTINGS_WORDS } from "../types";

import { DRAWER_CONTROL } from "./drawer-control";

type Props = {
  /** The surface the panel is on, which decides who owns a type's id. */
  surface: FieldSurface;
  field: BuilderField;
  readOnly?: boolean;
  onChange: (next: BuilderField) => void;
  /** Whether "Read only" and "Hidden" are offered; the surface decides. */
  switches?: boolean;
  /** Where a hidden field is not shown, in the surface's words. */
  hiddenHelp?: string;
  /** The type's and the surface's own display settings. */
  children?: ReactNode;
};

export function DisplayTab({
  surface,
  field,
  readOnly = false,
  onChange,
  switches = true,
  hiddenHelp = NEUTRAL_FIELD_SETTINGS_WORDS.hiddenHelp,
  children,
}: Props): JSX.Element {
  const a = field.admin ?? {};
  const setA = (next: Partial<NonNullable<BuilderField["admin"]>>) =>
    onChange({ ...field, admin: { ...a, ...next } });

  return (
    <div className="space-y-4">
      {hasPlaceholder(surface, field.type) && (
        <div className="space-y-1">
          <Label htmlFor="field-placeholder">Placeholder</Label>
          <Input
            id="field-placeholder"
            className={DRAWER_CONTROL}
            value={a.placeholder ?? ""}
            disabled={readOnly}
            onChange={e => setA({ placeholder: e.target.value })}
          />
        </div>
      )}

      {switches && (
        <>
          <SwitchRow
            ariaLabel="Read only"
            label="Read only"
            help="Displayed but cannot be edited."
            checked={a.readOnly === true}
            disabled={readOnly}
            onChange={v => setA({ readOnly: v })}
          />
          <SwitchRow
            ariaLabel="Hidden"
            label="Hidden"
            help={hiddenHelp}
            checked={a.hidden === true}
            disabled={readOnly}
            onChange={v => setA({ hidden: v })}
          />
        </>
      )}

      {children}
    </div>
  );
}

function SwitchRow({
  ariaLabel,
  label,
  help,
  checked,
  onChange,
  disabled,
}: {
  ariaLabel: string;
  label: string;
  help: string;
  checked: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <div className="flex items-start gap-3">
      <Switch
        aria-label={ariaLabel}
        checked={checked}
        disabled={disabled}
        onCheckedChange={onChange}
      />
      <div className="flex-1 min-w-0">
        <Label className="text-sm font-medium">{label}</Label>
        <div className="text-xs text-muted-foreground">{help}</div>
      </div>
    </div>
  );
}
