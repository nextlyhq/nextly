/**
 * The shapes the shared field settings panel takes: what a surface configures,
 * what a field type says about its own settings, and the panel's props.
 *
 * The panel edits one field definition and reports every change to its host,
 * which decides where the change goes (the Builder's draft, a form's
 * definition, a user field). It writes nothing itself, so a surface's storage
 * and save stay that surface's.
 */
import type { FieldSurface, FieldValidationRule } from "nextly/field-catalog";
import type { ComponentType, ReactNode } from "react";

import type { BuilderField } from "@admin/components/features/schema-builder/types";

/**
 * The field the panel edits: a field definition as the admin holds it, with
 * the id that tells it apart from its siblings while it is edited.
 */
export type FieldSettingsField = BuilderField;

/** The panel's tabs, in the order they are shown. */
export type FieldSettingsTab =
  | "general"
  | "validation"
  | "display"
  | "conditions"
  | "advanced";

/** What a settings control is given: the field, and where its changes go. */
export interface FieldSettingsControlProps {
  field: FieldSettingsField;
  /** True when nothing may be changed; the control still shows its values. */
  readOnly: boolean;
  onChange: (next: FieldSettingsField) => void;
}

/**
 * What a surface's own settings are given: a settings control's props, and the
 * containers the field sits in, outermost first, for settings that depend on
 * where the field is (a unique column means nothing inside repeating rows).
 */
export interface FieldSettingsSurfaceControlProps
  extends FieldSettingsControlProps {
  ancestors: readonly FieldSettingsField[];
  /** The other fields beside it, for a setting that names one of them. */
  siblings: readonly FieldSettingsField[];
}

/**
 * What a surface's own Conditions tab is given: the field, where its changes
 * go, and the fields beside it that a condition may read.
 */
export type FieldSettingsConditionsProps = FieldSettingsSurfaceControlProps;

/**
 * A field type's own settings, as the panel shows them.
 *
 * `defining` holds the settings that make a field this type (a link's
 * collection, a dropdown's options), drawn first in General, before the
 * settings every field has. `tabs` holds its other settings, drawn after the
 * panel's own in the tab named. A type with neither has no settings of its own.
 */
export interface FieldTypeSettings {
  defining?: ComponentType<FieldSettingsControlProps>;
  /**
   * @experimental Whether `defining` sets the field's default itself (marked
   * on a choice's own row, say), so General draws no Default value of its
   * own: one place edits the default. Drawn when absent.
   */
  definesDefault?: boolean;
  tabs?: Partial<
    Record<FieldSettingsTab, ComponentType<FieldSettingsControlProps>>
  >;
}

/** A setting a surface fixes, when it fixes it, and why. */
export interface FixedFieldSetting {
  setting: "name" | "type";
  /** Always, or once the field has been saved on this surface. */
  when: "always" | "saved";
  /** Shown beside the fixed setting, so a person knows why it cannot change. */
  reason: string;
}

/**
 * @experimental The panel's words that depend on who fills the field in, and
 * where: an editor in an entry, a visitor in a form, an admin on the user
 * form. Each surface says its own; the panel never branches on which surface
 * it is on.
 */
export interface FieldSettingsWords {
  /** Under Label: who sees the label, and where. */
  labelHelp: string;
  /** In the Required card: what a required field stops. */
  requiredHelp: string;
  /** Under Default value: when the default is used. */
  defaultValueHelp: string;
  /** Under Display's Hidden switch: where a hidden field is not shown. */
  hiddenHelp: string;
}

/**
 * @experimental The words a surface that names none of its own is given:
 * true of a field wherever it is filled in.
 */
export const NEUTRAL_FIELD_SETTINGS_WORDS: FieldSettingsWords = {
  labelHelp: "What people see above the field. Left blank, the name is shown.",
  requiredHelp: "It can't be saved without a value",
  defaultValueHelp: "Filled in when no value is given.",
  hiddenHelp: "Not shown where the field is filled in.",
};

/**
 * How one surface configures the panel. A surface adds behaviour only through
 * this object; the panel never asks which surface it is on.
 */
export interface FieldSettingsSurface {
  /** The surface whose plugin field types the panel names. */
  surface: FieldSurface;
  /** The name a label gives a field, followed while the field is unsaved. */
  deriveName: (label: string) => string;
  /**
   * @experimental Why a name the field is given cannot be saved on this surface, in words for the
   * person, or `null` when it can. Asked of the name as it is typed and as the label derives it,
   * and of a name the surface fixes, and shown beside it; a name the surface keeps where it is
   * saved is the check's to let pass. A surface whose rule depends on where the field sits builds
   * this for the field it shows. Absent, names are not checked here.
   */
  checkName?: (name: string) => string | null;
  /** Settings the surface fixes. */
  fixed?: readonly FixedFieldSetting[];
  /** The surface's own settings, drawn after the panel's in the tab named. */
  extraSettings?: Partial<
    Record<FieldSettingsTab, ComponentType<FieldSettingsSurfaceControlProps>>
  >;
  /**
   * Its conditions: `sibling`, a condition on a field beside this one, as the
   * entry form evaluates it; `none`, where fields carry no conditions; or the
   * surface's own editor, drawn as the whole Conditions tab, for a surface
   * whose conditions take a shape the shared one does not (a form's show or
   * hide on several conditions, say).
   */
  conditions: "sibling" | "none" | ComponentType<FieldSettingsConditionsProps>;
  /**
   * @experimental The tabs this surface fills. The panel shows these, always
   * in its own order (General, Validation, Display, Conditions, Advanced), and
   * leaves the rest out rather than opening a tab onto a placeholder. General
   * is always shown. Absent, all five.
   */
  tabs?: readonly FieldSettingsTab[];
  /**
   * @experimental The surface's own words for who fills the field in, and
   * where (`FieldSettingsWords`). Any it leaves out are the neutral ones.
   */
  words?: Partial<FieldSettingsWords>;
  /**
   * @experimental Narrows the validation rules the Validation tab offers for a
   * type to those this surface enforces. Given the rules core allows for the
   * type; absent, all of them are offered. A rule the surface's runtime ignores
   * would let an author set a limit that is never applied.
   */
  validationRules?: (
    type: string,
    allowed: readonly FieldValidationRule[]
  ) => readonly FieldValidationRule[];
  /**
   * @experimental Whether Display offers "Read only" and "Hidden", which mean
   * something in the record editor; false on a surface they mean nothing on.
   * Shown when absent.
   */
  displaySwitches?: boolean;
  /**
   * @experimental Whether General offers Width, how much of a row the field
   * takes in the entry form; false on a surface that stores no width, where
   * the choice would be kept nowhere. Shown when absent.
   */
  widthSetting?: boolean;
  /**
   * @experimental Whether a plugin field type's declared settings are drawn;
   * false on a surface that cannot store them, where the panel says so
   * instead of offering controls whose values would be kept nowhere. Drawn
   * when absent.
   */
  pluginSettings?: boolean;
  /**
   * @experimental A type's own settings on this surface, by type id, used in
   * place of the core table's: a form's checkbox is one yes/no, where the
   * entry form's is a set of choices. A type named here is known at once,
   * without waiting for the plugin list.
   */
  typeSettings?: Readonly<Partial<Record<string, FieldTypeSettings>>>;
}

export interface FieldSettingsPanelProps {
  surface: FieldSettingsSurface;
  field: FieldSettingsField;
  /** The containers the field sits in, outermost first; empty at the top. */
  ancestors: readonly FieldSettingsField[];
  /** The other fields beside it, which its conditions may name. */
  siblings: readonly FieldSettingsField[];
  /**
   * Whether the field has been saved on this surface. A saved field's name no
   * longer follows its label, and what the surface fixes once saved is fixed.
   */
  saved: boolean;
  /** Show every setting without letting any change. */
  readOnly?: boolean;
  /** Called with the whole field after each change, at once. */
  onChange: (next: FieldSettingsField) => void;
  /** Closes the panel; a close button is shown only when it is given. */
  onClose?: () => void;
  /** The host's own actions, drawn in the header (Delete, say). */
  actions?: ReactNode;
  /**
   * @experimental The host's control drawn beside the field's name in
   * General: the Schema Builder's Rename… for a saved field.
   */
  nameAction?: ReactNode;
}
