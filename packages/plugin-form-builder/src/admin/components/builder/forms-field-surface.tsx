"use client";

/**
 * The forms surface's configuration of the shared settings panel.
 *
 * The panel draws what every field has (label, name, help text, required,
 * width, default value, the validation rules, placeholder); this module adds
 * what only a form has, and narrows what a form does not honour:
 * - a dropdown's and a radio group's choices, stored as plain label and value
 *   pairs with a description line where they are drawn as radios or
 *   checkboxes, whether a dropdown takes several, and a one-choice
 *   dropdown's placeholder and whether it starts empty;
 * - a checkbox as one yes or no, with no list of choices;
 * - a text area's rows, a file's accepted types and several files, a date's
 *   bounds, a number's step and a hidden field's value;
 * - a file's size limit, which a form stores on the field;
 * - the form's own show-or-hide logic on several conditions, as its own tab;
 * - only the validation rules the form's checks enforce for the type;
 * - no Read only or Hidden switches, which mean something in the entry editor
 *   and nothing on a public form;
 * - a type fixed once the form has saved the field.
 *
 * Each control edits the form field through `panel-field`, so what the panel
 * has no place for is carried and written back unchanged.
 *
 * @module admin/components/builder/forms-field-surface
 */

import {
  FieldOptionsEditor,
  SegmentedChoice,
  withOptionIds,
  type FieldOptionsEditorProps,
  type FieldSettingsConditionsProps,
  type FieldSettingsControlProps,
  type FieldSettingsSurface,
  type FieldSettingsSurfaceControlProps,
} from "@nextlyhq/plugin-sdk/admin";
import {
  Button,
  Checkbox,
  FormLabelWithTooltip,
  Input,
  Label,
  Switch,
  Textarea,
} from "@nextlyhq/ui";
import { type JSX, type ReactNode, useCallback, useState } from "react";

import type {
  AnyFieldValidation,
  AnyFormField,
  ChoiceExtras,
  ChoiceLayout,
  ChoiceLimits,
} from "../../../types";
import { enforcedValidationRules } from "../../../utils/enforced-validation";
import { oneResponseEmailField } from "../../../utils/field-references";
import {
  comparesByEmail,
  ONE_RESPONSE_FIELD_REASON,
} from "../../../utils/one-response-field";
import { useFormBuilder } from "../../context/FormBuilderContext";
import { UploadsStatusAlert } from "../uploads-status-alert";

import { ConditionalLogicEditor } from "./ConditionalLogicEditor";
import { fromPanelField, toPanelField, withFormOnly } from "./panel-field";

/**
 * The name a label gives a new field: a key for the submission data, which
 * must start with a letter and hold only letters, digits and underscores.
 * "Full name" becomes `full_name`. A label with none of those letters (one in
 * Japanese, say) still gives a name, `field`, which the host makes unique on
 * the form: the picker adds nothing without a name, so an empty one would
 * refuse the label outright.
 */
export function formFieldName(label: string): string {
  const name = label
    .normalize("NFKD")
    // The accents NFKD splits off ("é" becomes "e" and a combining mark).
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^[^a-z]+/, "")
    .replace(/_+$/, "");
  return name || (label.trim() ? "field" : "");
}

/** The form field a control edits, and how it writes a change back. */
function useFormField({ field, onChange }: FieldSettingsControlProps): {
  form: AnyFormField;
  update: (changes: Partial<AnyFormField>) => void;
} {
  return {
    form: fromPanelField(field),
    update: changes => onChange(withFormOnly(field, changes)),
  };
}

/** One labelled setting, as the panel draws its own. */
function Setting({
  id,
  label,
  help,
  children,
}: {
  id: string;
  label: string;
  help: string;
  children: ReactNode;
}): JSX.Element {
  return (
    <div className="space-y-2">
      <FormLabelWithTooltip label={label} htmlFor={id} description={help} />
      {children}
    </div>
  );
}

/** One yes-or-no setting. */
function Toggle({
  id,
  label,
  help,
  checked,
  readOnly,
  onChange,
}: {
  id: string;
  label: string;
  help: string;
  checked: boolean;
  readOnly: boolean;
  onChange: (checked: boolean) => void;
}): JSX.Element {
  return (
    <div className="flex items-center gap-3">
      <Checkbox
        id={id}
        checked={checked}
        disabled={readOnly}
        onCheckedChange={value => onChange(value === true)}
      />
      <FormLabelWithTooltip label={label} htmlFor={id} description={help} />
    </div>
  );
}

type KitOption = FieldOptionsEditorProps["options"][number];

/**
 * A dropdown's or radio group's choices. The options editor works on rows
 * with ids for drag and drop, which a form does not store: they live here and
 * `panel-field` strips them on the way back.
 */
function FormChoices(props: FieldSettingsControlProps): JSX.Element {
  const { field, readOnly, onChange } = props;
  const [rows, setRows] = useState<KitOption[]>(() =>
    withOptionIds(field.options ?? [])
  );
  const changeRows = useCallback(
    (next: KitOption[]) => {
      setRows(next);
      const options = next.map(
        ({ label, value, description, image, icon, keepInPlace }) => ({
          label,
          value,
          ...(description === undefined ? {} : { description }),
          ...(image === undefined ? {} : { image }),
          ...(icon === undefined ? {} : { icon }),
          ...(keepInPlace === undefined ? {} : { keepInPlace }),
        })
      );
      const form = fromPanelField({ ...field, options });
      onChange(
        toPanelField(
          {
            ...form,
            defaultValue: defaultAmong(
              form.defaultValue,
              options.map(option => option.value)
            ),
          },
          field.id
        )
      );
    },
    [field, onChange]
  );
  // A radio list, or a dropdown taking several (drawn as checkboxes), shows
  // a second line under each choice; a one-choice dropdown's options show
  // one, and it has an empty first choice instead.
  const several = field.type === "select" && field.hasMany === true;
  // A radio list and a set of checkboxes draw each choice as its own control,
  // so they take pictures, an Other choice and a layout too.
  const listed = field.type === "radio" || several;
  const extras = fromPanelField(field) as ChoiceExtras;
  // The default is marked on its choice's row, one place for it: a radio
  // where the field takes one answer, a checkbox on each where several.
  // Several defaults are the form's own setting, which the panel's field
  // has no place for, so they are written through the form field.
  const setDefaults = (values: string[]) =>
    onChange(withDefaults(field, values, several));
  return (
    <div className="space-y-4">
      <fieldset disabled={readOnly} className="contents">
        <FieldOptionsEditor
          options={rows}
          onOptionsChange={changeRows}
          descriptions={listed}
          {...(listed && extras.choicePictures !== undefined
            ? { pictures: extras.choicePictures }
            : {})}
          defaults={{
            several,
            chosen: chosenDefaults(fromPanelField(field).defaultValue),
            onDefaultsChange: setDefaults,
          }}
          // A value is taken from its label until the author asks to see it.
          valuesSwitch
          // A choice may keep its place only while the choices are shuffled;
          // its place is kept, unread, while they aren't.
          keepInPlace={listed && extras.shuffleChoices === true}
        />
      </fieldset>
      {listed && <ChoiceExtrasSettings {...props} />}
      {field.type === "select" && (
        <Toggle
          id={`${field.id}-several`}
          label="Allow several choices"
          help="A visitor may pick more than one option."
          checked={field.hasMany === true}
          readOnly={readOnly}
          // Several defaults become the first where one answer is taken.
          onChange={hasMany =>
            onChange(
              withDefaults(
                { ...field, hasMany },
                chosenDefaults(fromPanelField(field).defaultValue),
                hasMany
              )
            )
          }
        />
      )}
      {several && <PickLimitsSettings {...props} />}
      {field.type === "select" && !several && <EmptyChoice {...props} />}
    </div>
  );
}

/** A choice field's default as the values chosen, none where it has none. */
function chosenDefaults(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.filter(
      (each): each is string => typeof each === "string" && each !== ""
    );
  }
  return typeof value === "string" && value !== "" ? [value] : [];
}

/**
 * `field` with `chosen` as its default, in the shape `several` takes: a list,
 * or the first value alone; none where none is chosen.
 */
function withDefaults(
  field: FieldSettingsControlProps["field"],
  chosen: readonly string[],
  several: boolean
): FieldSettingsControlProps["field"] {
  const { defaultValue: _dropped, ...form } = fromPanelField(field);
  void _dropped;
  const first = chosen[0];
  if (first === undefined) return toPanelField(form, field.id);
  return toPanelField(
    { ...form, defaultValue: several ? [...chosen] : first },
    field.id
  );
}

/** The pictures a list's choices may carry, as the segmented choice offers them. */
const PICTURE_CHOICES = [
  { value: "none", label: "None" },
  { value: "images", label: "Images" },
  { value: "icons", label: "Icons" },
] as const;

/** How a list's choices may sit, as the segmented choice offers them. */
const LAYOUT_CHOICES: readonly { value: ChoiceLayout; label: string }[] = [
  { value: "list", label: "List" },
  { value: "2-columns", label: "2 columns" },
  { value: "3-columns", label: "3 columns" },
  { value: "inline", label: "Inline" },
];

/**
 * What a radio list and a set of checkboxes add to their choices, under
 * them: a picture with each (set on the choice's own row), an "Other" choice
 * with a box for the visitor's own answer, and how the choices sit. The
 * defaults are stored as nothing, as a field saved before them is.
 */
function ChoiceExtrasSettings(props: FieldSettingsControlProps): JSX.Element {
  const { field, readOnly, onChange } = props;
  const extras = fromPanelField(field) as ChoiceExtras;
  const set = (changes: Partial<ChoiceExtras>) =>
    onChange(withFormOnly(field, changes));
  const picturesId = `${field.id}-pictures`;
  const layoutId = `${field.id}-layout`;
  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <Label id={picturesId}>Pictures</Label>
        <SegmentedChoice
          aria-labelledby={picturesId}
          size="bordered"
          options={PICTURE_CHOICES}
          value={extras.choicePictures ?? "none"}
          disabled={readOnly}
          onSelect={next =>
            set({
              choicePictures:
                next === "images" || next === "icons" ? next : undefined,
              // Pictures read best three to a row, until laid out otherwise.
              ...(next === "images" && extras.choiceLayout === undefined
                ? { choiceLayout: "3-columns" }
                : {}),
            })
          }
        />
        <p className="text-xs text-muted-foreground">
          An image or an icon above each choice, set on its row.
        </p>
      </div>
      <OtherChoiceSettings {...props} />
      <div className="space-y-2">
        <Label id={layoutId}>Layout</Label>
        <SegmentedChoice
          aria-labelledby={layoutId}
          size="bordered"
          options={LAYOUT_CHOICES}
          value={extras.choiceLayout ?? "list"}
          disabled={readOnly}
          onSelect={next =>
            set({
              choiceLayout:
                next === "list" ? undefined : (next as ChoiceLayout),
            })
          }
        />
        <p className="text-xs text-muted-foreground">
          Columns become one on a narrow screen.
        </p>
      </div>
      <Toggle
        id={`${field.id}-shuffle`}
        label="Shuffle choices"
        help="Each visitor sees the choices in a new order. Choices kept in place and “Other” stay where they are."
        checked={extras.shuffleChoices === true}
        readOnly={readOnly}
        // Off is stored as nothing, as a field saved before the setting is.
        onChange={on => set({ shuffleChoices: on ? true : undefined })}
      />
    </div>
  );
}

/**
 * How many choices a dropdown taking several asks for: two numbers, blank
 * for no limit, the same in both for exactly that many. A pair that can't
 * be met is said at once; the form's own check refuses to save it.
 */
function PickLimitsSettings(props: FieldSettingsControlProps): JSX.Element {
  const { field, readOnly, onChange } = props;
  const limits = (fromPanelField(field) as { choiceLimits?: ChoiceLimits })
    .choiceLimits;
  const setLimit = (key: "min" | "max", value: number | undefined) => {
    const next = { ...limits, [key]: value };
    // A bound left blank is stored as none, and no bounds as no setting.
    const kept: ChoiceLimits = {
      ...(next.min === undefined ? {} : { min: next.min }),
      ...(next.max === undefined ? {} : { max: next.max }),
    };
    const choiceLimits =
      kept.min === undefined && kept.max === undefined ? undefined : kept;
    onChange(withFormOnly(field, { choiceLimits }));
  };
  const fewestId = `${field.id}-fewest-picks`;
  const mostId = `${field.id}-most-picks`;
  const unmet =
    limits?.min !== undefined &&
    limits.max !== undefined &&
    limits.max < limits.min;
  return (
    <div className="space-y-2">
      <div className="grid grid-cols-2 gap-3">
        {[
          { id: fewestId, label: "Fewest picks", key: "min" as const },
          { id: mostId, label: "Most picks", key: "max" as const },
        ].map(each => (
          <div key={each.key} className="space-y-1">
            <Label htmlFor={each.id}>{each.label}</Label>
            <Input
              id={each.id}
              type="number"
              min={1}
              step={1}
              inputMode="numeric"
              value={limits?.[each.key] ?? ""}
              disabled={readOnly}
              aria-invalid={unmet}
              onChange={e =>
                setLimit(each.key, numberOrUndefined(e.target.value))
              }
            />
          </div>
        ))}
      </div>
      {unmet ? (
        <p role="alert" className="text-xs text-destructive">
          The most picks can&apos;t be fewer than the fewest.
        </p>
      ) : (
        <p className="text-xs text-muted-foreground">
          Blank for no limit. The same in both asks for exactly that many.
        </p>
      )}
    </div>
  );
}

/**
 * The "Other" choice: a quiet "Add “Other” choice" while there is none, and
 * once there is, its words and its box's example text, and a way to take it
 * away. Empty words store nothing, so the page says "Other" and "Please say".
 */
function OtherChoiceSettings(props: FieldSettingsControlProps): JSX.Element {
  const { field, readOnly, onChange } = props;
  const other = (fromPanelField(field) as ChoiceExtras).otherChoice;
  const setOther = (next: ChoiceExtras["otherChoice"]) =>
    onChange(withFormOnly(field, { otherChoice: next }));
  if (other === undefined) {
    return (
      <button
        type="button"
        disabled={readOnly}
        onClick={() => setOther({})}
        className="rounded-sm text-sm text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
      >
        <span aria-hidden="true">+ </span>
        Add “Other” choice
      </button>
    );
  }
  const words = (value: string) => (value === "" ? undefined : value);
  return (
    <div className="space-y-2 rounded-md border border-border p-2">
      <div className="flex items-center gap-2">
        <Input
          aria-label="Other choice's words"
          value={other.label ?? ""}
          placeholder="Other"
          disabled={readOnly}
          onChange={event =>
            setOther({ ...other, label: words(event.target.value) })
          }
          className="h-7 flex-1 text-sm"
        />
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-label="Remove the Other choice"
          disabled={readOnly}
          onClick={() => setOther(undefined)}
          className="h-7 px-2 text-xs"
        >
          Remove
        </Button>
      </div>
      <Input
        aria-label="Other box's example text"
        value={other.placeholder ?? ""}
        placeholder="Please say"
        disabled={readOnly}
        onChange={event =>
          setOther({ ...other, placeholder: words(event.target.value) })
        }
        className="h-7 text-xs"
      />
      <p className="text-xs text-muted-foreground">
        Last in the list, with a box for the visitor&rsquo;s own answer, which
        is saved as they typed it.
      </p>
    </div>
  );
}

/**
 * A one-choice dropdown's empty first choice: its words (the placeholder,
 * "Choose…" where there are none), and whether the dropdown starts on it at
 * all. Off, it opens on the default choice, or the first one, and has no
 * words to set.
 */
function EmptyChoice(props: FieldSettingsControlProps): JSX.Element {
  const { field, readOnly, onChange } = props;
  const form = fromPanelField(field) as Extract<
    AnyFormField,
    { type: "select" }
  >;
  const startEmpty = form.startEmpty !== false;
  const placeholderId = `${field.id}-placeholder`;
  const switchId = `${field.id}-start-empty`;
  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <Label htmlFor={placeholderId}>Placeholder</Label>
        <Input
          id={placeholderId}
          aria-describedby={`${placeholderId}-help`}
          value={field.admin?.placeholder ?? ""}
          placeholder="Choose…"
          disabled={readOnly || !startEmpty}
          onChange={event =>
            onChange({
              ...field,
              admin: {
                ...field.admin,
                placeholder:
                  event.target.value === "" ? undefined : event.target.value,
              },
            })
          }
        />
        <p
          id={`${placeholderId}-help`}
          className="text-xs text-muted-foreground"
        >
          Shown until a choice is made. Not sent with the answer.
        </p>
      </div>
      <div className="flex items-start justify-between gap-4">
        <div className="space-y-1">
          <Label htmlFor={switchId}>Start empty</Label>
          <p id={`${switchId}-help`} className="text-xs text-muted-foreground">
            Visitors must pick. Off: it opens on the default choice, or the
            first one.
          </p>
        </div>
        <Switch
          id={switchId}
          aria-describedby={`${switchId}-help`}
          checked={startEmpty}
          disabled={readOnly}
          // On is the default, stored as nothing, as a dropdown saved before
          // the setting is.
          onCheckedChange={on =>
            onChange(
              withFormOnly(field, { startEmpty: on ? undefined : false })
            )
          }
        />
      </div>
    </div>
  );
}

/**
 * A choice field's default, kept only where its choices still hold it: a
 * default naming a choice that was removed or renamed is one the form's check
 * would refuse, so it goes rather than being saved.
 */
function defaultAmong(value: unknown, choices: readonly string[]): unknown {
  if (Array.isArray(value)) {
    const kept = value.filter(each => choices.includes(each as string));
    return kept.length > 0 ? kept : undefined;
  }
  return typeof value === "string" && !choices.includes(value)
    ? undefined
    : value;
}

/** A number input whose empty value means "not set". */
function numberOrUndefined(text: string): number | undefined {
  if (text.trim() === "") return undefined;
  const value = Number(text);
  return Number.isFinite(value) ? value : undefined;
}

/** What a text area, a file, a date, a number and a hidden field add. */
function FormTypeSettings(
  props: FieldSettingsSurfaceControlProps
): JSX.Element | null {
  switch (props.field.type) {
    case "textarea":
      return <TextareaRows {...props} />;
    case "file":
      return <FileSettings {...props} />;
    case "date":
      return <DateBounds {...props} />;
    case "number":
      return <NumberStep {...props} />;
    case "hidden":
      return <HiddenValue {...props} />;
    case "email":
      return <OneResponseUse {...props} />;
    default:
      return null;
  }
}

/**
 * Whether this Email field is the one one response per email compares: chosen
 * here or in Settings, offered only while Settings compares by email and the
 * field can be compared (required, never hidden by a condition). Another
 * field is chosen to change it, so the switch is not turned off here.
 */
function OneResponseUse(props: FieldSettingsSurfaceControlProps): JSX.Element {
  const { form } = useFormField(props);
  const { settings, updateSettings } = useFormBuilder();
  const id = `${props.field.id}-one-response`;
  const byEmail = settings.oneResponse === "email";
  const chosen = byEmail && settings.oneResponseField === form.name;
  const help = !byEmail
    ? 'Only when Settings › One response per person is "One per email address".'
    : chosen
      ? "Compared for one response per person, so it stays required and always shown. Choose another Email field to change it."
      : comparesByEmail(form)
        ? "Compare this field for one response per person instead."
        : "Make it required, with no condition, to use it.";
  return (
    <div className="flex items-start justify-between gap-4">
      <div className="space-y-1">
        <Label htmlFor={id}>Use for one response per person</Label>
        <p id={`${id}-help`} className="text-xs text-muted-foreground">
          {help}
        </p>
      </div>
      <Switch
        id={id}
        aria-describedby={`${id}-help`}
        checked={chosen}
        disabled={
          props.readOnly || !byEmail || chosen || !comparesByEmail(form)
        }
        onCheckedChange={on => {
          if (on) updateSettings({ oneResponseField: form.name });
        }}
      />
    </div>
  );
}

/** A text area's height. */
function TextareaRows(props: FieldSettingsSurfaceControlProps): JSX.Element {
  const { form, update } = useFormField(props);
  const rows = (form as Extract<AnyFormField, { type: "textarea" }>).rows;
  const id = `${props.field.id}-rows`;
  return (
    <Setting
      id={id}
      label="Rows"
      help="The text area's height, in lines of text."
    >
      <Input
        id={id}
        type="number"
        min={2}
        max={20}
        disabled={props.readOnly}
        value={rows ?? ""}
        onChange={e => update({ rows: numberOrUndefined(e.target.value) })}
        className="w-24"
      />
    </Setting>
  );
}

/** The first and last date a visitor may pick. */
function DateBounds(props: FieldSettingsSurfaceControlProps): JSX.Element {
  const { form, update } = useFormField(props);
  const date = form as Extract<AnyFormField, { type: "date" }>;
  const id = props.field.id;
  return (
    <div className="grid grid-cols-2 gap-4">
      <Setting
        id={`${id}-min-date`}
        label="Earliest date"
        help="The first date a visitor may pick."
      >
        <Input
          id={`${id}-min-date`}
          type="date"
          disabled={props.readOnly}
          value={date.min ?? ""}
          onChange={e => update({ min: e.target.value || undefined })}
        />
      </Setting>
      <Setting
        id={`${id}-max-date`}
        label="Latest date"
        help="The last date a visitor may pick."
      >
        <Input
          id={`${id}-max-date`}
          type="date"
          disabled={props.readOnly}
          value={date.max ?? ""}
          onChange={e => update({ max: e.target.value || undefined })}
        />
      </Setting>
    </div>
  );
}

/** How far each press of a number's arrows moves it. */
function NumberStep(props: FieldSettingsSurfaceControlProps): JSX.Element {
  const { form, update } = useFormField(props);
  const validation: AnyFieldValidation = form.validation ?? {};
  const id = `${props.field.id}-step`;
  return (
    <Setting
      id={id}
      label="Step"
      help="How far each press of the arrows moves the number, 0.01 for cents."
    >
      <Input
        id={id}
        type="number"
        disabled={props.readOnly}
        placeholder="1"
        value={validation.step ?? ""}
        onChange={e =>
          update({
            validation: {
              ...validation,
              step: numberOrUndefined(e.target.value),
            },
          })
        }
        className="w-24"
      />
    </Setting>
  );
}

/** The value a hidden field sends. */
function HiddenValue(props: FieldSettingsSurfaceControlProps): JSX.Element {
  const { form, update } = useFormField(props);
  const id = `${props.field.id}-hidden-value`;
  return (
    <Setting
      id={id}
      label="Value"
      help="Sent with every submission, without the visitor seeing it."
    >
      <Input
        id={id}
        type="text"
        disabled={props.readOnly}
        value={typeof form.defaultValue === "string" ? form.defaultValue : ""}
        onChange={e => update({ defaultValue: e.target.value || undefined })}
      />
    </Setting>
  );
}

/**
 * What a consent's visitor agrees to. Each answer keeps the text it was given
 * under, so changing it here changes what later visitors agree to and leaves
 * earlier answers as they were.
 */
function ConsentText(props: FieldSettingsControlProps): JSX.Element {
  const { form, update } = useFormField(props);
  const text = (form as Extract<AnyFormField, { type: "consent" }>)
    .agreementText;
  const id = `${props.field.id}-agreement-text`;
  return (
    <Setting
      id={id}
      label="Agreement text"
      help="Shown beside the box. Each submission keeps the text it agreed to, so a change applies to later visitors only."
    >
      <Textarea
        id={id}
        rows={3}
        disabled={props.readOnly}
        value={text ?? ""}
        onChange={e => update({ agreementText: e.target.value })}
      />
    </Setting>
  );
}

/** A file's accepted types, and whether it takes several files. */
function FileSettings(props: FieldSettingsSurfaceControlProps): JSX.Element {
  const { form, update } = useFormField(props);
  const { readOnly } = props;
  const id = props.field.id;
  const file = form as Extract<AnyFormField, { type: "file" }>;
  return (
    <div className="space-y-4">
      <Setting
        id={`${id}-accept`}
        label="Accepted file types"
        help="File types a visitor may upload, separated by commas, such as image/* or application/pdf."
      >
        <Input
          id={`${id}-accept`}
          type="text"
          disabled={readOnly}
          placeholder="image/*,application/pdf"
          value={file.accept ?? ""}
          onChange={e => update({ accept: e.target.value || undefined })}
        />
      </Setting>
      <Toggle
        id={`${id}-multiple`}
        label="Allow several files"
        help="A visitor may upload more than one file."
        checked={file.multiple === true}
        readOnly={readOnly}
        onChange={multiple => update({ multiple })}
      />
      {/* Which notifications carry its files is chosen on each
          notification's page (Attach files from); a field's earlier switch
          stays stored as what a notification saved before attaches. */}
      {/* Said beside the field that takes files, where the author decides
          to ask for one, when the site cannot keep them. */}
      <UploadsStatusAlert />
    </div>
  );
}

/** A file's size limit, which a form stores on the field. */
function FileSizeSetting(
  props: FieldSettingsSurfaceControlProps
): JSX.Element | null {
  const { form, update } = useFormField(props);
  if (form.type !== "file") return null;
  const file = form as Extract<AnyFormField, { type: "file" }>;
  const id = `${props.field.id}-max-size`;
  return (
    <Setting
      id={id}
      label="Largest file (bytes)"
      help="The size a file may not exceed; 10485760 is 10 MB."
    >
      <Input
        id={id}
        type="number"
        min={0}
        disabled={props.readOnly}
        placeholder="10485760"
        value={file.maxFileSize ?? ""}
        onChange={e =>
          update({ maxFileSize: numberOrUndefined(e.target.value) })
        }
      />
    </Setting>
  );
}

/**
 * The form's own show-or-hide logic, on any number of conditions joined by
 * all or any: a shape the panel's single condition cannot hold.
 */
function FormConditions(props: FieldSettingsConditionsProps): JSX.Element {
  const { form, update } = useFormField(props);
  const { settings } = useFormBuilder();
  const siblings = props.siblings.map(fromPanelField);
  return (
    <fieldset disabled={props.readOnly} className="contents">
      <ConditionalLogicEditor
        field={form}
        allFields={siblings}
        onUpdate={update}
        // The Email field one response per email compares is always shown.
        lockedReason={
          oneResponseEmailField(settings) === form.name
            ? ONE_RESPONSE_FIELD_REASON
            : undefined
        }
      />
    </fieldset>
  );
}

/** Why a saved field's type cannot change. */
export const SAVED_TYPE_REASON =
  "A saved field keeps its type, so its answers stay readable. For another type, add a new field.";

/**
 * Why a saved field's name cannot change: its answers are stored under it, so
 * a new name would leave every earlier answer behind under the old one.
 */
export const SAVED_NAME_REASON =
  "Answers are stored under this name, so it stays as saved. For another name, add a new field.";

/** How the Form Builder configures the shared settings panel. */
export const FORMS_FIELD_SURFACE: FieldSettingsSurface = {
  surface: "forms",
  deriveName: formFieldName,
  fixed: [
    { setting: "type", when: "saved", reason: SAVED_TYPE_REASON },
    { setting: "name", when: "saved", reason: SAVED_NAME_REASON },
  ],
  extraSettings: { general: FormTypeSettings, validation: FileSizeSetting },
  conditions: FormConditions,
  // Visitors fill a form's fields in, and each submission keeps the answers.
  words: {
    labelHelp:
      "What visitors see above the field. Left blank, the name is shown.",
    requiredHelp: "Visitors can't submit the form without it",
    defaultValueHelp: "Filled in when a visitor opens the form.",
  },
  // Offered only where the form's checks read the rule for that type: a rule
  // nothing enforces would let an author set a limit visitors never meet.
  validationRules: (type, allowed) => {
    const enforced = enforcedValidationRules(type);
    return allowed.filter(rule => enforced.includes(rule));
  },
  displaySwitches: false,
  typeSettings: {
    // One yes or no (a consent box, say), never a list of choices.
    checkbox: {},
    // What the visitor agrees to is what makes a consent, so it comes first.
    consent: { defining: ConsentText },
    // Each marks its default on the choice's own row.
    select: { defining: FormChoices, definesDefault: true },
    radio: { defining: FormChoices, definesDefault: true },
  },
};
