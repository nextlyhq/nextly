"use client";

/**
 * Form Preview
 *
 * An interactive simulation of the form: real enabled inputs, conditional
 * logic evaluated live against what you type (the same evaluator the
 * runtime uses), the form's actual settings (button text, confirmation
 * behavior), and a device-width toggle. It is honest about what it is —
 * a faithful simulation inside the admin, not the published form; nothing
 * here submits anywhere.
 *
 * @module admin/components/builder/FormPreview
 */

import {
  adminMediaSrc,
  loadLucideIcons,
  useMediaItem,
} from "@nextlyhq/plugin-sdk/admin";
import {
  Button,
  Checkbox,
  IconGlyph,
  type IconSourceIcon,
  Input,
  Label,
  RadioGroup,
  RadioGroupItem,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Switch,
  Textarea,
} from "@nextlyhq/ui";
import { Eye, Monitor, Paperclip, RotateCcw, Smartphone } from "lucide-react";
import {
  type CSSProperties,
  type JSX,
  useEffect,
  useMemo,
  useState,
} from "react";

import type {
  AnyFormField,
  ChoiceLayout,
  CustomFormField,
  FormField,
} from "../../../types";
import { isKnownFormField } from "../../../types";
import { OTHER_VALUE, otherChoiceOf } from "../../../utils/other-choice";
import { useFormBuilder } from "../../context/FormBuilderContext";

import { hasStoredRedirectPage } from "./FormSettingsTab";
import {
  previewFields,
  previewIssues,
  rowColumns,
  rowsOf,
  shareOfRow,
  type HiddenBecause,
  type PreviewField,
} from "./preview-checks";

// ---------------------------------------------------------------------------
// Field rendering
// ---------------------------------------------------------------------------

function PreviewFieldInput({
  field,
  value,
  onChange,
}: {
  field: FormField;
  value: unknown;
  onChange: (value: unknown) => void;
}) {
  const id = `preview-${field.name}`;
  switch (field.type) {
    case "textarea":
      return (
        <Textarea
          id={id}
          value={typeof value === "string" ? value : ""}
          onChange={e => onChange(e.target.value)}
          rows={"rows" in field ? (field.rows ?? 4) : 4}
          placeholder={field.placeholder}
        />
      );
    case "checkbox":
    case "consent":
      // A real checkbox, not a toggle switch — the preview should look like
      // what a frontend form renders for this type.
      return (
        <Checkbox
          id={id}
          checked={Boolean(value)}
          onCheckedChange={checked => onChange(checked === true)}
        />
      );
    case "select": {
      // Taking several, it is a set of checkboxes on the page.
      if (field.allowMultiple === true) {
        return (
          <PreviewCheckboxes
            field={field}
            id={id}
            value={value}
            onChange={onChange}
          />
        );
      }
      const options = "options" in field ? (field.options ?? []) : [];
      return (
        <Select
          value={typeof value === "string" ? value : ""}
          onValueChange={onChange}
        >
          <SelectTrigger
            id={id}
            className="w-full bg-transparent border-input dark:bg-muted/50"
          >
            <SelectValue placeholder={field.placeholder ?? "Select…"} />
          </SelectTrigger>
          <SelectContent>
            {options.map(option => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      );
    }
    case "radio":
      return (
        <PreviewRadio field={field} id={id} value={value} onChange={onChange} />
      );
    case "number":
      return (
        <Input
          id={id}
          type="number"
          value={
            typeof value === "number" || typeof value === "string"
              ? String(value)
              : ""
          }
          onChange={e =>
            onChange(e.target.value === "" ? "" : Number(e.target.value))
          }
          placeholder={field.placeholder}
        />
      );
    case "date":
    case "time":
      return (
        <Input
          id={id}
          type={field.type}
          value={typeof value === "string" ? value : ""}
          onChange={e => onChange(e.target.value)}
        />
      );
    case "file":
      // Nothing uploads from a preview; the affordance is shown, disabled.
      return (
        <div className="flex items-center gap-2 border border-dashed border-border bg-muted/40 px-3 py-2 text-sm text-muted-foreground">
          <Paperclip className="h-4 w-4" aria-hidden="true" />
          File upload (disabled in preview)
        </div>
      );
    default:
      return (
        <Input
          id={id}
          type={
            field.type === "email"
              ? "email"
              : field.type === "url"
                ? "url"
                : field.type === "phone"
                  ? "tel"
                  : "text"
          }
          value={typeof value === "string" ? value : ""}
          onChange={e => onChange(e.target.value)}
          placeholder={field.placeholder}
        />
      );
  }
}

/** How a radio list's choices sit in the preview, as the page lays them out. */
const PREVIEW_CHOICE_LAYOUT: Readonly<Record<ChoiceLayout, string>> = {
  list: "flex flex-col gap-2",
  "2-columns": "grid grid-cols-1 gap-2 @min-[640px]/form-preview:grid-cols-2",
  "3-columns": "grid grid-cols-1 gap-2 @min-[640px]/form-preview:grid-cols-3",
  inline: "flex flex-wrap items-center gap-x-6 gap-y-2",
};

/**
 * A radio list as the page draws it: laid out as the form says, each choice
 * with its image where it has one, and an "Other" choice last with its box.
 * What is typed in the box is the answer, and typing picks Other, as the page
 * counts a typed answer; Other picked with nothing typed sends the tick the
 * submission's own checks refuse.
 */
function PreviewRadio({
  field,
  id,
  value,
  onChange,
}: {
  field: Extract<FormField, { type: "radio" }>;
  id: string;
  value: unknown;
  onChange: (value: unknown) => void;
}): JSX.Element {
  const options = field.options ?? [];
  const other = otherChoiceOf(field);
  const answer = typeof value === "string" ? value : "";
  // Other's tick and words are kept apart from the answer they make, so words
  // that begin with a choice's value are never read back as that choice.
  const [otherOn, setOtherOn] = useState(
    () =>
      other !== undefined &&
      answer !== "" &&
      !options.some(option => option.value === answer)
  );
  const [typed, setTyped] = useState(() =>
    otherOn && answer !== OTHER_VALUE ? answer : ""
  );
  return (
    <RadioGroup
      value={otherOn ? OTHER_VALUE : answer}
      onValueChange={next => {
        setOtherOn(next === OTHER_VALUE);
        onChange(next === OTHER_VALUE ? typed || OTHER_VALUE : next);
      }}
      className={PREVIEW_CHOICE_LAYOUT[field.choiceLayout ?? "list"]}
    >
      {options.map(option => (
        <div key={option.value} className="flex items-center gap-2">
          <RadioGroupItem value={option.value} id={`${id}-${option.value}`} />
          <PreviewChoicePicture field={field} option={option} />
          <Label htmlFor={`${id}-${option.value}`} className="font-normal">
            {option.label}
          </Label>
        </div>
      ))}
      {other === undefined ? null : (
        <PreviewOther
          id={id}
          other={other}
          typed={typed}
          control={<RadioGroupItem value={OTHER_VALUE} id={`${id}-other`} />}
          onType={text => {
            // Typing picks Other, as the page counts typed words.
            setTyped(text);
            setOtherOn(true);
            onChange(text || OTHER_VALUE);
          }}
        />
      )}
    </RadioGroup>
  );
}

/**
 * A set of checkboxes as the page draws it: laid out as the form says, each
 * choice with its picture, and an "Other" choice last with its box. What is
 * typed in the box is one of the answers, and typing ticks Other; Other ticked
 * with nothing typed sends the tick the submission's own checks refuse.
 */
function PreviewCheckboxes({
  field,
  id,
  value,
  onChange,
}: {
  field: Extract<FormField, { type: "select" }>;
  id: string;
  value: unknown;
  onChange: (value: unknown) => void;
}): JSX.Element {
  const options = field.options ?? [];
  const other = otherChoiceOf(field);
  const answers = Array.isArray(value)
    ? value.filter((each): each is string => typeof each === "string")
    : [];
  const isChoice = (each: string) =>
    options.some(option => option.value === each);
  // Other's tick and words are kept apart from the answers they make, last
  // among them, so words that begin with a choice's value stay Other's.
  const [otherOn, setOtherOn] = useState(
    () => other !== undefined && answers.some(each => !isChoice(each))
  );
  const [typed, setTyped] = useState(() => {
    const kept = answers.find(each => !isChoice(each));
    return kept === undefined || kept === OTHER_VALUE ? "" : kept;
  });
  const picks = otherOn ? answers.slice(0, -1) : answers;
  const otherAnswer = otherOn ? typed || OTHER_VALUE : undefined;
  const withOther = (next: string[], answer: string | undefined) =>
    onChange(answer === undefined ? next : [...next, answer]);
  return (
    <div
      role="group"
      aria-labelledby={`${id}-label`}
      className={PREVIEW_CHOICE_LAYOUT[field.choiceLayout ?? "list"]}
    >
      {options.map(option => (
        <div key={option.value} className="flex items-center gap-2">
          <Checkbox
            id={`${id}-${option.value}`}
            checked={picks.includes(option.value)}
            onCheckedChange={checked =>
              withOther(
                checked === true
                  ? [...picks, option.value]
                  : picks.filter(each => each !== option.value),
                otherAnswer
              )
            }
          />
          <PreviewChoicePicture field={field} option={option} />
          <Label htmlFor={`${id}-${option.value}`} className="font-normal">
            {option.label}
          </Label>
        </div>
      ))}
      {other === undefined ? null : (
        <PreviewOther
          id={id}
          other={other}
          typed={typed}
          control={
            <Checkbox
              id={`${id}-other`}
              checked={otherOn}
              onCheckedChange={checked => {
                setOtherOn(checked === true);
                withOther(
                  picks,
                  checked === true ? typed || OTHER_VALUE : undefined
                );
              }}
            />
          }
          onType={text => {
            // Typing ticks Other, as the page counts typed words.
            setTyped(text);
            setOtherOn(true);
            withOther(picks, text || OTHER_VALUE);
          }}
        />
      )}
    </div>
  );
}

/**
 * The "Other" choice as the page draws it: its control and words, and the
 * box beside it, named by the words.
 */
function PreviewOther({
  id,
  other,
  typed,
  control,
  onType,
}: {
  id: string;
  other: { label: string; placeholder: string };
  typed: string;
  control: JSX.Element;
  onType: (text: string) => void;
}): JSX.Element {
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center gap-2">
        {control}
        <Label
          id={`${id}-other-label`}
          htmlFor={`${id}-other`}
          className="font-normal"
        >
          {other.label}
        </Label>
      </div>
      <Input
        aria-labelledby={`${id}-other-label`}
        value={typed}
        placeholder={other.placeholder}
        onChange={event => onType(event.target.value)}
      />
    </div>
  );
}

/** A choice's picture in the preview, of the kind its field draws, if any. */
function PreviewChoicePicture({
  field,
  option,
}: {
  field: { choicePictures?: "images" | "icons" };
  option: { image?: string; icon?: string };
}): JSX.Element | null {
  if (field.choicePictures === "images" && option.image !== undefined) {
    return <PreviewChoiceImage mediaId={option.image} />;
  }
  if (field.choicePictures === "icons" && option.icon !== undefined) {
    return <PreviewChoiceIcon iconId={option.icon} />;
  }
  return null;
}

/**
 * A choice's icon, read from the admin's own icon set (the one its icon
 * fields load, so no second set ships) and drawn as ui draws one. Nothing
 * while it loads, or where the set doesn't draw it.
 */
function PreviewChoiceIcon({ iconId }: { iconId: string }): JSX.Element | null {
  const [icon, setIcon] = useState<IconSourceIcon | null>(null);
  useEffect(() => {
    let live = true;
    loadLucideIcons()
      .then(source => source.resolve(iconId))
      .then(found => {
        if (live) setIcon(found);
      })
      .catch(() => {
        if (live) setIcon(null);
      });
    return () => {
      live = false;
    };
  }, [iconId]);
  if (icon === null) return null;
  return <IconGlyph icon={icon} className="h-5 w-5 shrink-0" />;
}

/** A choice's image, small, beside its words, read as the library reads it. */
function PreviewChoiceImage({
  mediaId,
}: {
  mediaId: string;
}): JSX.Element | null {
  const item = useMediaItem(mediaId);
  if (item.data === undefined) return null;
  return (
    <img
      src={adminMediaSrc(item.data.url)}
      alt=""
      className="h-10 w-10 rounded-sm border border-border object-cover"
    />
  );
}

/**
 * Preview for a plugin-contributed field. The plugin owns the real input, which
 * renders from its own component in the live form; the builder preview shows a
 * labeled placeholder so the field's presence and order stay visible.
 */
function PluginFieldPreview({ field }: { field: CustomFormField }) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={`preview-${field.name}`}>
        {field.label || field.name}
        {field.required && <span className="ml-1 text-destructive">*</span>}
      </Label>
      <div className="flex items-center gap-2 border border-dashed border-border bg-muted/40 px-3 py-2 text-sm text-muted-foreground">
        Custom field ({field.type}) — renders from its plugin component in the
        live form.
      </div>
      {field.helpText && (
        <p className="text-xs text-muted-foreground">{field.helpText}</p>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export interface FormPreviewProps {
  /** Array of form fields to preview (built-in or plugin-contributed). */
  fields: AnyFormField[];
  /** Form metadata */
  formData?: {
    name?: string;
    slug?: string;
    description?: string;
  };
}

/**
 * What the visitor is told after a successful submission.
 *
 * Its own component because the fall-through belongs to the MESSAGE branch: a
 * confirmation this does not name is previewed as a thank-you note, which is
 * how the page redirect came to be previewed as something it is not. Each
 * confirmation that is not a message has to be named here.
 */
function Confirmation({
  settings,
}: {
  settings: {
    confirmationType?: string;
    redirectUrl?: string;
    successMessage?: string;
    redirectPage?: unknown;
  };
}) {
  const panel = "border border-border bg-muted/40 p-4 text-sm text-foreground";

  if (settings.confirmationType === "redirect") {
    return (
      <p className={panel}>
        The visitor would now be redirected to{" "}
        <span className="font-mono">
          {settings.redirectUrl || "(no redirect URL set)"}
        </span>
        .
      </p>
    );
  }

  if (settings.confirmationType === "relationship") {
    // Whether a page is actually named, not merely that this confirmation is
    // chosen. Claiming a redirect with no page saved describes something that
    // cannot happen: the save is refused, and a form that reached this state
    // another way resolves to no redirect at all.
    const named = hasStoredRedirectPage(settings);
    return (
      <p className={panel}>
        {named
          ? "The visitor would now be redirected to the linked page. Its URL is built when the form is submitted, from the pattern the site configured for that collection."
          : "No page is selected yet, so this form has no destination. Choose one under Settings, or pick a different confirmation."}
      </p>
    );
  }

  return (
    <p className={panel}>
      {settings.successMessage || "Thank you for your submission!"}
    </p>
  );
}

/** A size the preview draws the visitor's page at. */
type Device = "desktop" | "phone";

/** The widths the preview draws the form at. */
const DEVICES: ReadonlyArray<{
  value: Device;
  label: string;
  icon: typeof Monitor;
}> = [
  { value: "desktop", label: "Desktop", icon: Monitor },
  { value: "phone", label: "Phone", icon: Smartphone },
];

/**
 * How wide the form is drawn at each size, in CSS px, inside the page's
 * padding. Its fields sit at their widths from 640 px of form width and
 * stack below it, so the desktop form shows them side by side and the
 * phone's stacks them.
 */
export const PREVIEW_FORM_WIDTH_PX: Readonly<Record<Device, number>> = {
  desktop: 672,
  phone: 330,
};

/** The page's padding and border around the form (`p-6`, `border`), in px. */
export const PREVIEW_PAGE_INSET_PX: number = 2 * 24 + 2 * 1;

/**
 * One row of the form's fields, each in a column as wide as its share of the
 * row, from 640 px of form width (the `form-preview` container); narrower,
 * one under another. A column whose field is not on the page holds its place
 * while fields sit side by side, as on the site, and takes no room stacked;
 * a row with no field on the page takes no room, nor a gap, at all.
 */
function PreviewRow({
  row,
  children,
}: {
  row: readonly PreviewField[];
  children: (each: PreviewField) => JSX.Element | null;
}): JSX.Element {
  return (
    <div
      data-preview-row=""
      className="grid grid-cols-1 items-start gap-5 [&:not(:has(>[data-preview-column]:not(:empty)))]:hidden @min-[640px]/form-preview:[grid-template-columns:var(--preview-row-columns)]"
      style={
        {
          "--preview-row-columns": rowColumns(
            row.map(each => shareOfRow(each.field))
          ),
        } as CSSProperties
      }
    >
      {row.map(each => (
        <div
          key={each.field.name}
          data-preview-column={each.field.name}
          className="min-w-0 empty:hidden @min-[640px]/form-preview:empty:block"
        >
          {children(each)}
        </div>
      ))}
    </div>
  );
}

/** Desktop or Phone, as a pair of pressed buttons rather than tabs. */
function DeviceSwitch({
  device,
  onChange,
}: {
  device: Device;
  onChange: (device: Device) => void;
}): JSX.Element {
  return (
    <div
      role="group"
      aria-label="Preview width"
      className="inline-flex rounded-md border border-border bg-card p-0.5"
    >
      {DEVICES.map(each => (
        <button
          key={each.value}
          type="button"
          aria-pressed={device === each.value}
          onClick={() => onChange(each.value)}
          className="inline-flex h-7 items-center gap-1.5 rounded-[5px] px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-pressed:bg-muted aria-pressed:text-foreground"
        >
          <each.icon className="h-3.5 w-3.5" aria-hidden="true" />
          {each.label}
        </button>
      ))}
    </div>
  );
}

/** Why a shown-anyway field is not on the visitor's page. */
const HIDDEN_NOTE: Record<HiddenBecause, string> = {
  "hidden-field": "Hidden field: sent with every submission, never shown.",
  condition: "Hidden by a condition: shown once its condition is met.",
};

/** One field on the preview's page, with what the checks said about it. */
function PreviewFieldRow({
  field,
  hidden,
  value,
  issue,
  onChange,
}: {
  field: AnyFormField;
  hidden: HiddenBecause | undefined;
  value: unknown;
  issue: string | undefined;
  onChange: (value: unknown) => void;
}): JSX.Element {
  if (!isKnownFormField(field)) return <PluginFieldPreview field={field} />;
  const label = (
    <Label id={`preview-${field.name}-label`} htmlFor={`preview-${field.name}`}>
      {field.label || field.name}
      {field.required && <span className="ml-1 text-destructive">*</span>}
    </Label>
  );
  return (
    <div
      className={`space-y-1.5 ${hidden === undefined ? "" : "rounded-md border border-dashed border-border p-3 opacity-70"}`}
    >
      {field.type === "consent" ? (
        // The box is labelled by what the visitor agrees to, as a site shows
        // it; the field's own label names the question above it.
        <>
          <p className="text-sm font-medium text-foreground">
            {field.label || field.name}
          </p>
          <div className="flex items-start gap-2">
            <PreviewFieldInput
              field={field}
              value={value}
              onChange={onChange}
            />
            <Label
              htmlFor={`preview-${field.name}`}
              className="block font-normal leading-snug"
            >
              {field.agreementText}
              <span className="ml-1 text-destructive">*</span>
            </Label>
          </div>
        </>
      ) : field.type === "checkbox" ? (
        <div className="flex items-center gap-2">
          <PreviewFieldInput field={field} value={value} onChange={onChange} />
          {label}
        </div>
      ) : (
        <>
          {label}
          <PreviewFieldInput field={field} value={value} onChange={onChange} />
        </>
      )}
      {field.helpText && (
        <p className="text-xs text-muted-foreground">{field.helpText}</p>
      )}
      {issue === undefined ? null : (
        <p className="text-xs text-destructive">{issue}</p>
      )}
      {hidden === undefined ? null : (
        <p className="text-xs text-muted-foreground">{HIDDEN_NOTE[hidden]}</p>
      )}
    </div>
  );
}

export function FormPreview({
  fields,
  formData,
}: FormPreviewProps): JSX.Element {
  const { settings } = useFormBuilder();
  const [values, setValues] = useState<Record<string, unknown>>({});
  // Each Reset draws the fields anew, so what a control keeps of its own
  // (an Other choice's tick and words) is cleared with the values.
  const [resets, setResets] = useState(0);
  const [device, setDevice] = useState<Device>("desktop");
  const [showHidden, setShowHidden] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [issues, setIssues] = useState<ReadonlyMap<string, string>>(
    () => new Map()
  );

  // The fields as the visitor meets them, with their conditions run against
  // what has been typed (the same evaluator the site runs).
  const all = useMemo(() => previewFields(fields, values), [fields, values]);
  const onPage = all.filter(each => each.hidden === undefined);
  const drawn = showHidden ? all : onPage;
  // The rows the fields are laid out in, as on the site: a hidden field is
  // never on the page, so it takes no place unless shown here on request,
  // while a field its condition hides keeps its place in the row.
  const rows = useMemo(
    () =>
      rowsOf(
        showHidden ? all : all.filter(each => each.hidden !== "hidden-field"),
        each => each.field
      ),
    [all, showHidden]
  );
  const isDrawn = (each: PreviewField) => drawn.includes(each);

  const reset = () => {
    setValues({});
    setResets(count => count + 1);
    setConfirmed(false);
    setIssues(new Map());
  };

  // The site's own checks over the fields on the page: what it would refuse,
  // the preview refuses, field by field. Nothing is sent anywhere.
  const simulateSubmit = () => {
    const refused = previewIssues(
      onPage.map(each => each.field),
      values
    );
    setIssues(refused);
    if (refused.size === 0) setConfirmed(true);
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <DeviceSwitch device={device} onChange={setDevice} />
        <label className="inline-flex items-center gap-2 text-sm text-foreground">
          <Switch
            checked={showHidden}
            onCheckedChange={setShowHidden}
            aria-label="Show hidden fields"
          />
          Show hidden fields
        </label>
        <span className="flex-1" />
        <Button type="button" variant="outline" size="sm" onClick={reset}>
          <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
          Reset
        </Button>
      </div>

      {/* The form on a tinted stage, so the sheet inside reads as the
          visitor's page rather than as more of the admin. */}
      <div className="flex justify-center rounded-md border border-border bg-muted/30 p-4 sm:p-6">
        {/* The visitor's page, and inside its padding the form itself: the
            container its rows read is the form's own, padding-free box, as
            on the site, so the preview stacks where the page would. */}
        <div
          className="w-full rounded-md border border-border bg-background p-6"
          style={{
            maxWidth: PREVIEW_FORM_WIDTH_PX[device] + PREVIEW_PAGE_INSET_PX,
          }}
        >
          <div
            data-preview-device={device}
            className="@container/form-preview space-y-5"
          >
            <div>
              <h3 className="text-lg font-semibold text-foreground">
                {formData?.name || "Untitled form"}
              </h3>
              {formData?.description && (
                <p className="mt-1 text-sm text-muted-foreground">
                  {formData.description}
                </p>
              )}
            </div>

            {confirmed ? (
              <div className="space-y-4">
                <Confirmation settings={settings} />
                <Button type="button" variant="outline" onClick={reset}>
                  Fill again
                </Button>
              </div>
            ) : (
              <>
                {onPage.length === 0 && (
                  <p className="text-sm text-muted-foreground">
                    No fields to show yet. Add them on Builder.
                  </p>
                )}
                {rows.map(row => (
                  <PreviewRow key={row[0].field.name} row={row}>
                    {each =>
                      isDrawn(each) ? (
                        <PreviewFieldRow
                          key={`${each.field.name}-${String(resets)}`}
                          field={each.field}
                          hidden={each.hidden}
                          value={values[each.field.name]}
                          issue={issues.get(each.field.name)}
                          onChange={value =>
                            setValues(prev => ({
                              ...prev,
                              [each.field.name]: value,
                            }))
                          }
                        />
                      ) : null
                    }
                  </PreviewRow>
                ))}
                <Button
                  type="button"
                  onClick={simulateSubmit}
                  disabled={onPage.length === 0}
                >
                  {settings.submitButtonText || "Submit"}
                </Button>
              </>
            )}
          </div>
        </div>
      </div>

      <p className="flex items-center gap-2 text-xs text-muted-foreground">
        <Eye className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        {
          "Answers here run the form's conditions and checks, but are never saved and send no email."
        }
      </p>
    </div>
  );
}

export default FormPreview;
