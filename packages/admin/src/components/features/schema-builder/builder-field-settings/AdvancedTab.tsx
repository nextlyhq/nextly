// Why: Advanced flags on a single field. PR E1 dropped Index. PR E3
// adds the "unique disabled when nested inside a repeating container"
// rule (Q9 + brainstorm Option B 2026-05-04). The disabled state is
// driven by an `isInsideRepeatingAncestor` prop computed at the page
// level via the helper in lib/builder/is-inside-repeating-ancestor.
import { Label, Switch } from "@nextlyhq/ui";
import { neverTranslatable } from "nextly/config";
import { isFieldGroupFieldType } from "nextly/field-group-type";
import type { JSX } from "react";

import { isAlwaysUniqueBuiltIn } from "@admin/lib/builder/constants";
import { fieldLocalized } from "@admin/lib/builder/field-localized";

import { BUILDER_KIND_NOUN, type BuilderKind } from "../builder-config";
import type { BuilderField } from "../types";

type Props = {
  field: BuilderField;
  /** The kind whose setting the Translatable help points to. */
  kind: BuilderKind;
  readOnly?: boolean;
  /**
   * Whether Unique stays changeable while `readOnly` holds the rest: a collection's built-in title,
   * whose Unique alone is the person's to set. Translatable stays as `readOnly` says.
   */
  uniqueChangeable?: boolean;
  /**
   * PR E3: when true, the `unique` switch is disabled with an
   * explanatory tooltip. Computed page-side via
   * isInsideRepeatingAncestor(fieldId, allFields). Repeater rows and
   * repeatable component instances multiply, so a column-level UNIQUE
   * constraint applies across the whole table -- almost never what
   * the author meant.
   */
  isInsideRepeatingAncestor?: boolean;
  onChange: (next: BuilderField) => void;
};

const NESTED_UNIQUE_TOOLTIP =
  "Unique can't be enforced inside repeating rows or a repeatable field group. The constraint would apply across the whole table, not per row. For per-row uniqueness, use code-first config.";

// Says "field group", the name the person editing it knows: "component" is
// only the code's name for the same thing.
// Why a password field offers no Localized switch: the server refuses one marked translatable.
const NEVER_LOCALIZED_TOOLTIP =
  "A password is the same in every language, so it can't be translated.";

const FIELD_GROUP_LOCALIZED_TOOLTIP =
  "A field group's localization is set by the fields inside it, not by this switch — a field group reference holds no value of its own to translate. Enable Internationalization on the field group's own settings, then turn on Translatable on the inner fields that need per-language values.";

export function AdvancedTab({
  field,
  kind,
  readOnly = false,
  uniqueChangeable = false,
  isInsideRepeatingAncestor = false,
  onChange,
}: Props): JSX.Element {
  const adv = field.advanced ?? {};
  const setAdv = (next: Partial<NonNullable<BuilderField["advanced"]>>) =>
    onChange({ ...field, advanced: { ...adv, ...next } });

  // A collection's slug is unique through its table's own index: shown on, and not switchable.
  const alwaysUnique = isAlwaysUniqueBuiltIn(field, kind === "collection");
  // Read-only holds Unique too, except where the field's Unique is the one setting left to change.
  const uniqueDisabled =
    (readOnly && !uniqueChangeable) ||
    isInsideRepeatingAncestor ||
    alwaysUnique;
  // A component/field-group REFERENCE field produces no column and stores no
  // value, so localizing it is structurally unbacked: the flag would save and
  // change nothing, which reads as the Apply button being broken. What the
  // author wants is localized CONTENT, and that lives in the component's own
  // fields — so the switch is disabled and says where to go instead.
  // A password, like a virtual field, is the same in every language: the server refuses one
  // marked translatable, so the switch does not offer it either (the same predicate as the
  // server's).
  const neverLocalized = neverTranslatable({ type: field.type });
  const localizedDisabled =
    readOnly || isFieldGroupFieldType(field.type) || neverLocalized;

  return (
    <div className="space-y-4">
      <SwitchRow
        ariaLabel="Unique"
        label="Unique"
        help={
          alwaysUnique
            ? "Every entry's slug is unique."
            : isInsideRepeatingAncestor
              ? NESTED_UNIQUE_TOOLTIP
              : "Disallow duplicate values in this column."
        }
        checked={alwaysUnique || adv.unique === true}
        disabled={uniqueDisabled}
        onChange={v => setAdv({ unique: v })}
      />
      <SwitchRow
        // Called Translatable, as the field's row badge calls it.
        ariaLabel="Translatable"
        label="Translatable"
        help={
          isFieldGroupFieldType(field.type)
            ? FIELD_GROUP_LOCALIZED_TOOLTIP
            : neverLocalized
              ? NEVER_LOCALIZED_TOOLTIP
              : // Names the kind being edited: a Single and a field group have
                // the same Internationalization setting a collection has.
                `Store a different value per language. Text fields are translatable by default; switch it to override. Requires the ${BUILDER_KIND_NOUN[kind]}'s Internationalization setting and a migration to create the translations table.`
        }
        // when the author hasn't set this explicitly, reflect the backend
        // smart default (text-like fields localize by default) so the switch shows
        // the effective state instead of always reading as off. A field-group
        // reference always reads OFF: the switch is disabled above, and a
        // legacy save could still carry `localized: true` on the reference —
        // displaying it would present dead metadata as an active setting.
        checked={fieldLocalized(field)}
        disabled={localizedDisabled}
        onChange={v => setAdv({ localized: v })}
      />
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
  badge,
}: {
  ariaLabel: string;
  label: string;
  help: string;
  checked: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
  badge?: string;
}) {
  return (
    <div className="flex items-start gap-3">
      <Switch
        aria-label={ariaLabel}
        checked={checked}
        disabled={disabled}
        onCheckedChange={onChange}
      />
      <div className="flex-1">
        <div className="flex items-center gap-2">
          <Label>{label}</Label>
          {badge && (
            // PR E1: neutral disabled-chip styling instead of amber.
            // Mirrors the Settings modal's Advanced tab from PR B so the
            // visual language is consistent across the admin.
            <span className="text-xs border border-border bg-muted text-muted-foreground rounded-sm px-1.5 py-0.5">
              {badge}
            </span>
          )}
        </div>
        <div className="text-xs text-muted-foreground">{help}</div>
      </div>
    </div>
  );
}
