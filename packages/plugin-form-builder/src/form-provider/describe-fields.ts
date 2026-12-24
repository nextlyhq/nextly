/**
 * The forms plugin's fields as a form provider describes them: each of its
 * field types as the plain HTML control the page builder's Form block draws,
 * with its label, help, placeholder, options and limits.
 *
 * What a control cannot say is carried as opaque values for the plugin's own
 * script (`provider`), a conditional field's condition among them, with
 * whether it is required while it shows. Without that script every field
 * shows, none of them is required in the browser, and the plugin's server
 * leaves a field whose condition failed out of what it checks; an answer
 * sent for it is still kept.
 *
 * @module form-provider/describe-fields
 */
import type {
  FormFieldDescription,
  FormFieldKind,
} from "@nextlyhq/plugin-sdk/blocks";

import { hiddenPrefillOf } from "../config/hidden-prefill";
import { FILES_PER_FIELD } from "../handlers/visitor-upload";
import type { AnyFormField } from "../types";
import { pickLimitsOf, pickRuleWords } from "../utils/choice-limits";
import {
  OTHER_ANSWER_LIMIT,
  OTHER_VALUE,
  otherChoiceOf,
  otherTextName,
} from "../utils/other-choice";
import { uploadLimitOf, type UploadSettings } from "../utils/upload-rules";
import {
  BUILT_IN_VISITOR_WORDS,
  type VisitorWords,
} from "../utils/visitor-words";

import { postedShapeOf, type PostedShape } from "./posted-answer";

/** The control each of the plugin's own field types is drawn as. */
export const FIELD_KINDS: Readonly<Record<string, FormFieldKind>> = {
  text: "text",
  email: "email",
  number: "number",
  phone: "tel",
  url: "url",
  textarea: "textarea",
  select: "select",
  checkbox: "checkbox",
  radio: "radio",
  file: "file",
  date: "date",
  time: "time",
  hidden: "hidden",
  consent: "checkbox",
};

/** A finite number, or `undefined`. */
function finite(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

/** Non-empty text, or `undefined`. */
function words(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

/**
 * A select's or radio's options, as stored, each with a value and its words,
 * and its description where `described` (a radio list, or a dropdown taking
 * several, drawn as checkboxes): a one-choice dropdown's options show one
 * line, so it carries none.
 */
function optionsOf(
  field: Record<string, unknown>,
  described: boolean
): NonNullable<FormFieldDescription["options"]>[number][] {
  const stored = Array.isArray(field.options) ? field.options : [];
  // Only the kind of picture the field draws, and only where its choices are
  // drawn one by one.
  const pictures = described ? field.choicePictures : undefined;
  // A choice keeps its place only where the list is shuffled at all.
  const shuffled = described && field.shuffleChoices === true;
  return stored.flatMap(option => {
    if (typeof option !== "object" || option === null) return [];
    const { value, label, description, image, icon, keepInPlace } =
      option as Record<string, unknown>;
    if (typeof value !== "string" || value === "") return [];
    const line = described ? words(description) : undefined;
    return [
      {
        value,
        label: typeof label === "string" ? label : value,
        ...(line === undefined ? {} : { description: line }),
        ...pictureOf(pictures, image, icon),
        ...keptInPlace(shuffled, keepInPlace),
      },
    ];
  });
}

/** That a choice keeps its place, where its list is shuffled at all. */
function keptInPlace(
  shuffled: boolean,
  keepInPlace: unknown
): { keepInPlace?: true } {
  return shuffled && keepInPlace === true ? { keepInPlace: true } : {};
}

/** A choice's picture of the kind its field draws, or nothing. */
function pictureOf(
  pictures: unknown,
  image: unknown,
  icon: unknown
): { image?: string } | { icon?: string } {
  const id =
    pictures === "images"
      ? words(image)
      : pictures === "icons"
        ? words(icon)
        : undefined;
  if (id === undefined) return {};
  return pictures === "images" ? { image: id } : { icon: id };
}

/** The layouts a list's choices may take besides one under another. */
const CHOICE_LAYOUTS: ReadonlySet<string> = new Set<
  NonNullable<FormFieldDescription["layout"]>
>(["2-columns", "3-columns", "inline"]);

/**
 * What a radio list or a set of checkboxes adds to its choices: its layout,
 * where it is anything but a list, and its "Other" choice, with the value its
 * tick sends and the name its box posts under, which a post folds into the
 * answer (`foldOtherAnswer`). A one-choice dropdown adds neither.
 */
function choiceExtrasOf(
  field: AnyFormField,
  raw: Record<string, unknown>,
  words: VisitorWords
): Pick<FormFieldDescription, "layout" | "other" | "shuffle"> {
  const other = otherChoiceOf(field, {
    label: words.other,
    placeholder: words.otherPlaceholder,
  });
  const listed =
    field.type === "radio" ||
    (field.type === "select" && raw.allowMultiple === true);
  const layout = raw.choiceLayout;
  return {
    ...(listed && typeof layout === "string" && CHOICE_LAYOUTS.has(layout)
      ? { layout: layout as NonNullable<FormFieldDescription["layout"]> }
      : {}),
    // Ordered for each visitor by the plugin's own script.
    ...(listed && raw.shuffleChoices === true ? { shuffle: true } : {}),
    ...(other === undefined
      ? {}
      : {
          other: {
            label: other.label,
            placeholder: other.placeholder,
            value: OTHER_VALUE,
            textName: otherTextName(field.name),
            // The most an answer is kept with, so the box stops a longer one.
            maxLength: OTHER_ANSWER_LIMIT,
          },
        }),
  };
}

/** The words a field is labelled with: a consent box's are what it agrees to. */
function labelOf(field: AnyFormField, raw: Record<string, unknown>): string {
  const own = words(field.label) ?? field.name;
  return field.type === "consent" ? (words(raw.agreementText) ?? own) : own;
}

/**
 * A field's help and placeholder, where it has them; the help ends with the
 * rule its picks are held to (`hint`), so a visitor reads it before ticking.
 */
function wordingOf(
  field: AnyFormField,
  hint?: string
): Pick<FormFieldDescription, "help" | "placeholder"> {
  const own = words(field.helpText);
  const help =
    hint === undefined ? own : own === undefined ? hint : `${own} ${hint}`;
  const placeholder = words(field.placeholder);
  return {
    ...(help === undefined ? {} : { help }),
    ...(placeholder === undefined ? {} : { placeholder }),
  };
}

/**
 * A field's pattern as a browser's `pattern` attribute must say it to accept
 * the same answers the server does. The server tests `new RegExp(pattern)`,
 * which passes when any part of the answer matches; a browser compiles the
 * attribute as `^(?:pattern)$` with the `v` flag, so it must match the whole
 * value. Allowing any text around the pattern restores "any part matches".
 * A pattern the browser could not compile under `v` is left out, because a
 * browser ignores an invalid one anyway, and the server's check still applies.
 */
function browserPattern(pattern: string | undefined): string | undefined {
  if (pattern === undefined) return undefined;
  const stated = `[\\s\\S]*(?:${pattern})[\\s\\S]*`;
  try {
    new RegExp(`^(?:${stated})$`, "v");
    return stated;
  } catch {
    return undefined;
  }
}

/**
 * The field types whose default a page never draws: consent is given by the
 * visitor, never ticked for them; a hidden field's value is read from the
 * stored form when it is sent; a file cannot be chosen for anyone.
 */
const NO_DEFAULT: ReadonlySet<string> = new Set(["consent", "hidden", "file"]);

/**
 * A field's default, as the control it is drawn as takes it: an option's
 * value, several for a dropdown taking several (drawn as checkboxes), `true`
 * for a lone checkbox ticked, or a text-like field's text. Nothing where
 * none is set.
 */
function defaultOf(
  field: AnyFormField,
  raw: Record<string, unknown>,
  many: boolean
): Pick<FormFieldDescription, "defaultValue"> {
  if (NO_DEFAULT.has(field.type)) return {};
  const value = raw.defaultValue;
  if (many) return listDefault(value);
  if (field.type === "checkbox") {
    return value === true ? { defaultValue: true } : {};
  }
  return textDefault(value);
}

/** A dropdown's several default options: its non-empty values. */
function listDefault(
  value: unknown
): Pick<FormFieldDescription, "defaultValue"> {
  const values = Array.isArray(value)
    ? value.filter(
        (each): each is string => typeof each === "string" && each !== ""
      )
    : [];
  return values.length === 0 ? {} : { defaultValue: values };
}

/** One default option or a field's text, a number's as text. */
function textDefault(
  value: unknown
): Pick<FormFieldDescription, "defaultValue"> {
  if (typeof value === "number" && Number.isFinite(value)) {
    return { defaultValue: String(value) };
  }
  return typeof value === "string" && value !== ""
    ? { defaultValue: value }
    : {};
}

/** The limits a control states: a number's bounds, a file's types, a pattern. */
function limitsOf(
  field: AnyFormField,
  raw: Record<string, unknown>
): Pick<FormFieldDescription, "accept" | "min" | "max" | "pattern"> {
  const validation = (raw.validation ?? {}) as Record<string, unknown>;
  const number = field.type === "number";
  const min = number ? finite(validation.min) : undefined;
  const max = number ? finite(validation.max) : undefined;
  const accept = field.type === "file" ? words(raw.accept) : undefined;
  const pattern = browserPattern(words(validation.pattern));
  return {
    ...(accept === undefined ? {} : { accept }),
    ...(min === undefined ? {} : { min }),
    ...(max === undefined ? {} : { max }),
    ...(pattern === undefined ? {} : { pattern }),
  };
}

/**
 * What a file field takes in one post: its largest file, as the upload
 * rules judge it, and several files only where it takes several. The page
 * builder reads a plain form post only up to what these add up to.
 */
function fileLimitsOf(
  field: AnyFormField,
  raw: Record<string, unknown>,
  uploads: UploadSettings | undefined
): Pick<FormFieldDescription, "maxSize" | "maxFiles"> {
  if (field.type !== "file" || uploads === undefined) return {};
  return {
    maxSize: uploadLimitOf(raw, uploads),
    ...(raw.multiple === true ? { maxFiles: FILES_PER_FIELD } : {}),
  };
}

/**
 * One of the plugin's fields as a description, or `undefined` for a field
 * no plain control can take (a type another plugin added). `uploads` is the
 * plugin's upload settings, which a file field's limits are judged by.
 */
export function describeField(
  field: AnyFormField,
  uploads?: UploadSettings,
  words: VisitorWords = BUILT_IN_VISITOR_WORDS.en
): FormFieldDescription | undefined {
  const raw = field as unknown as Record<string, unknown>;
  const kind = FIELD_KINDS[field.type];
  if (kind === undefined || typeof field.name !== "string") return undefined;
  const choices = field.type === "select" || field.type === "radio";
  const picks = picksOf(field, words);
  // A Dropdown taking several answers is drawn as a group of checkboxes, the
  // control that sends one name more than once.
  const many = field.type === "select" && raw.allowMultiple === true;
  return {
    name: field.name,
    label: labelOf(field, raw),
    kind: many ? "checkbox" : kind,
    // A conditional field's requirement holds only while its condition does:
    // the plugin's script asks for it while the field shows (`providerData`),
    // and its server judges it; a page with no script would demand it always.
    ...(field.required === true && !conditional(raw) ? { required: true } : {}),
    ...wordingOf(field, picks.hint),
    ...(choices
      ? { options: optionsOf(raw, field.type === "radio" || many) }
      : {}),
    ...(choices ? choiceExtrasOf(field, raw, words) : {}),
    ...(choices ? refusalOf(field, many, words) : {}),
    ...defaultOf(field, raw, many),
    // Only a single-choice dropdown has an empty first choice to leave out;
    // absent, it starts empty, as every form saved before this setting does.
    ...(field.type === "select" && !many && raw.startEmpty === false
      ? { startEmpty: false }
      : {}),
    ...limitsOf(field, raw),
    ...fileLimitsOf(field, raw, uploads),
    ...providerData(raw, {
      ...picks.data,
      ...requiredWhileShown(field, many, words),
    }),
    ...widthOf(field),
  };
}

/**
 * Why the server refuses a choice field's answer where a browser can't say
 * so itself, in the page's language, drawn beside it after a send with no
 * script: a required set of checkboxes with none ticked, or "Other" ticked
 * and its box left empty. A required field offering Other may be refused
 * for either (the browser can't require a pick there, since typed words
 * with nothing picked are an answer), so it gives no reason of its own, and
 * the form's general words stand, as for a field with neither.
 */
function refusalOf(
  field: AnyFormField,
  many: boolean,
  words: VisitorWords
): Pick<FormFieldDescription, "refusal"> {
  const other = otherChoiceOf(field) !== undefined;
  const required = field.required === true;
  const limits = pickLimitsOf(field);
  // A field held to a number of picks is refused for the count, which its
  // rule says, unless an empty Other box or, with no lower bound, no pick
  // at all could be the reason too.
  if (limits !== undefined) {
    const countOnly = !other && (!required || limits.min !== undefined);
    return countOnly
      ? { refusal: pickRuleWords(limits, "refusal", words) }
      : {};
  }
  if (other) return required ? {} : { refusal: words.otherEmpty };
  return many && required ? { refusal: words.atLeastOne } : {};
}

/** A share of a row a field may take, as the description names it. */
type Width = NonNullable<FormFieldDescription["width"]>;

/** Every share of a row a field may take. */
const WIDTHS: ReadonlySet<string> = new Set<Width>([
  "25%",
  "33%",
  "50%",
  "66%",
  "75%",
  "100%",
]);

/** Whether `value` is one of the six shares a description can carry. */
function isWidth(value: unknown): value is Width {
  return typeof value === "string" && WIDTHS.has(value);
}

/**
 * A field's stored width (`admin.width`), so the page draws it at its share
 * of a row as the preview does. Nothing where none is stored, or where what
 * is stored is not one of the six, so the field is drawn full width.
 */
function widthOf(field: AnyFormField): Pick<FormFieldDescription, "width"> {
  const width: unknown = field.admin?.width;
  return isWidth(width) ? { width } : {};
}

/** Whether a field's showing depends on a condition. */
function conditional(field: Record<string, unknown>): boolean {
  return (
    (field.conditionalLogic as { enabled?: unknown } | undefined)?.enabled ===
    true
  );
}

/**
 * What the plugin's script needs to ask for a required conditional field
 * while it shows, and only then: the words a set of checkboxes with none
 * ticked is refused with (any other control is refused in the browser's own
 * words, these standing in where it has none), and the word a screen reader
 * hears after its label. Nothing for any other field.
 */
function requiredWhileShown(
  field: AnyFormField,
  many: boolean,
  words: VisitorWords
): Record<string, string> {
  const raw = field as unknown as Record<string, unknown>;
  if (field.required !== true || !conditional(raw)) return {};
  return {
    "forms-required": many ? words.atLeastOne : words.refused,
    "forms-required-said": words.required,
  };
}

/**
 * The kind of answer a field gives a condition, as the server reads a post
 * of it (`transformFormData`): a number, a ticked box, a consent with the
 * words agreed to, several picks or files, a trimmed text, or the value as
 * sent. `stored` for a hidden field whose value is, or may be, the stored
 * form's, which a page never has.
 */
export type AnswerType = (
  | { readonly kind: "number" | "checkbox" | "many" | "files" | "text" }
  | { readonly kind: "consent"; readonly text?: string }
  | { readonly kind: "plain" | "stored" }
) & {
  /**
   * For a field offering Other: its tick's value and the name its box's
   * words post under, which the server folds into the answer
   * (`postedPicks`).
   */
  readonly other?: string;
  readonly otherText?: string;
  /** How its posted values make its answer (`postedAnswer`). */
  readonly shape?: PostedShape;
  /** The field's type, which its answer is coerced by (`coercedAnswer`). */
  readonly type?: string;
};

/** Field types whose answer is kept trimmed. */
const TRIMMED: ReadonlySet<string> = new Set([
  "text",
  "email",
  "phone",
  "url",
  "textarea",
]);

/**
 * Whether a hidden field has a stored value its post falls back to, as the
 * server reads one (`storedHiddenOf`). An empty one reads as no answer.
 */
function storedFallback(raw: Record<string, unknown>): boolean {
  const value = raw.defaultValue;
  return (
    (typeof value === "number" && Number.isFinite(value)) ||
    (typeof value === "string" && value.trim() !== "")
  );
}

/** A field as stored, read for what its answer is. */
type StoredField = Record<string, unknown>;

/** A consent's answer: agreed, with the words agreed to where it has some. */
function consentAnswerType(raw: StoredField): AnswerType {
  const text = raw.agreementText;
  return typeof text === "string"
    ? { kind: "consent", text }
    : { kind: "consent" };
}

/**
 * A hidden field's answer: the stored form's where it isn't filled from the
 * page, or is filled from it with a stored value to fall back to, which the
 * page is never given; otherwise the text the page fills it with.
 */
function hiddenAnswerType(raw: StoredField): AnswerType {
  return {
    kind:
      hiddenPrefillOf(raw) === undefined || storedFallback(raw)
        ? "stored"
        : "text",
  };
}

/** {@link AnswerType} by field type, where it is not a text's or as sent. */
const ANSWER_TYPES: ReadonlyMap<string, (raw: StoredField) => AnswerType> =
  new Map<string, (raw: StoredField) => AnswerType>([
    ["number", () => ({ kind: "number" })],
    ["checkbox", () => ({ kind: "checkbox" })],
    ["consent", consentAnswerType],
    [
      "select",
      raw => ({ kind: raw.allowMultiple === true ? "many" : "plain" }),
    ],
    ["file", raw => ({ kind: raw.multiple === true ? "files" : "plain" })],
    ["hidden", hiddenAnswerType],
  ]);

/** {@link AnswerType} for one stored field. */
function answerTypeOf(field: AnyFormField): AnswerType {
  const raw = field as unknown as StoredField;
  const own = ANSWER_TYPES.get(field.type);
  const kind: AnswerType =
    own !== undefined
      ? own(raw)
      : { kind: TRIMMED.has(field.type) ? "text" : "plain" };
  return otherChoiceOf(field) === undefined
    ? kind
    : { ...kind, other: OTHER_VALUE, otherText: otherTextName(field.name) };
}

/**
 * For a conditional field, the kind of answer it and each field its
 * condition reads give (`AnswerType`), by name (a path's by the field its
 * first part names), so the plugin's script reads them from the page as the
 * server reads them from a post. Only fields the form has and a page can
 * draw; nothing for a field with no condition.
 */
export function answerTypesOf(
  field: AnyFormField,
  stored: readonly AnyFormField[],
  describedOf: (field: AnyFormField) => FormFieldDescription | undefined
): Record<string, AnswerType> | undefined {
  if (!conditional(field as unknown as Record<string, unknown>)) {
    return undefined;
  }
  // A condition may read into an answer by a path (`privacy.agreed`), which
  // the server follows from the field its first part names
  // (`getNestedValue`).
  const names = new Set([
    field.name,
    ...(field.conditionalLogic?.conditions ?? []).flatMap(each =>
      typeof each.field === "string"
        ? [each.field, each.field.split(".")[0] ?? each.field]
        : []
    ),
  ]);
  return Object.fromEntries(
    stored.flatMap(each => {
      if (!names.has(each.name)) return [];
      const described = describedOf(each);
      if (described === undefined) return [];
      return [
        [
          each.name,
          {
            ...answerTypeOf(each),
            shape: postedShapeOf(described),
            type: each.type,
          },
        ],
      ];
    })
  );
}

/**
 * What the plugin's own script reads about a field and a control cannot
 * say: its condition, as the plugin stores it, and the rest it is handed
 * (`more`). Opaque to the page builder.
 */
function providerData(
  field: Record<string, unknown>,
  more: Readonly<Record<string, string>> = {}
): {
  provider?: Record<string, string>;
} {
  const logic = field.conditionalLogic as { enabled?: unknown } | undefined;
  const data = {
    ...(logic?.enabled === true
      ? { "forms-condition": JSON.stringify(logic) }
      : {}),
    ...more,
  };
  return Object.keys(data).length === 0 ? {} : { provider: data };
}

/**
 * What a set of checkboxes asking for a number of picks adds: the rule in
 * the page's language as a hint under its label, and, for the plugin's own
 * script, the numbers and the words it refuses another count with.
 */
function picksOf(
  field: AnyFormField,
  words: VisitorWords
): { hint?: string; data?: Record<string, string> } {
  const limits = pickLimitsOf(field);
  if (limits === undefined) return {};
  const hint = pickRuleWords(limits, "hint", words);
  // A conditional field's count is the server's to hold: the choices' part
  // of the script can't tell whether it shows.
  if (conditional(field as unknown as Record<string, unknown>)) return { hint };
  return {
    hint,
    data: {
      ...(limits.min === undefined
        ? {}
        : { "forms-picks-min": String(limits.min) }),
      ...(limits.max === undefined
        ? {}
        : { "forms-picks-max": String(limits.max) }),
      "forms-picks-message": pickRuleWords(limits, "refusal", words),
    },
  };
}
