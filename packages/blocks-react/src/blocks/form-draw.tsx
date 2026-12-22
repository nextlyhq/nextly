/**
 * Drawing a form's fields and its answers, from one description: the same
 * markup for a simple form and a provider's, so both take the block's
 * styles.
 *
 * **Everything a visitor needs works with no script.** The browser refuses
 * an empty required field or a malformed email with its own message, from
 * the attributes drawn here. A send the server answered comes back as a
 * fragment (`#form-<id>-sent`, `-invalid`, `-closed`, `-error`) naming one
 * of the messages drawn here, hidden, which a CSS `:target` rule shows,
 * hiding the fields for a sent one (`FORM_RESULT_CSS`). The page itself
 * never changes, so it stays cacheable.
 *
 * **Required fields say so twice**: a visible `*`, which is decoration and
 * hidden from screen readers, and " (required)" in the label, read by them
 * and taken off screen. "* Required" is said once above the fields.
 *
 * **A field refused with no script says why beside it.** Each field carries
 * its refusal, hidden; a send refused for it comes back to
 * `#form-<id>-invalid-<n>`, its place among the fields, and the same
 * `:target` rule shows that line and puts focus on it, named with the
 * field's label for a screen reader.
 *
 * **The words the block writes itself follow the page's language** where a
 * provider gives them (`FormDrawing.words`), and are English otherwise.
 *
 * @module blocks/form-draw
 */
import {
  createElement,
  type CSSProperties,
  type ReactElement,
  type ReactNode,
} from "react";

// The package's own client entry, by its published name, so the bundle keeps
// it a module of its own whose `"use client"` a host's bundler honors.
import {
  FieldRefusal,
  KeptControl,
  type KeptAnswer,
} from "@nextlyhq/blocks-react/form-state";

import type {
  FormFieldDrawing,
  FormWordsDrawing,
  ResolvedIcon,
  ResolvedMedia,
} from "../context";

import { renderIconSvg } from "./icon";

/** What a send was answered with, as the fragment the visitor comes back to says. */
const FORM_OUTCOMES = ["sent", "invalid", "closed", "error"] as const;

/** One of {@link FORM_OUTCOMES}. */
type FormOutcome = (typeof FORM_OUTCOMES)[number];

/**
 * What a file field used to say, when a plain form post through the page
 * builder carried no file.
 *
 * @deprecated A file field is now sent with a plain form post, and nothing
 *   draws or answers these words. Kept so code importing it still builds;
 *   removed in a later release.
 */
export const FORM_FILE_NEEDS_SCRIPT =
  "This form needs JavaScript to send a file.";

/** The words shown when a send is accepted and nothing else was chosen. */
export const FORM_SENT_MESSAGE = "Thanks, we got your message.";

/** The words for each refusal, as a visitor reads them above the form. */
export const FORM_REFUSALS: Readonly<
  Record<Exclude<FormOutcome, "sent">, string>
> = {
  invalid: "Some answers weren't accepted. Please check them and send again.",
  closed: "This form isn't taking answers right now.",
  error: "Something went wrong. Please try again.",
};

/** Every word the block writes itself, as it is drawn. */
export type FormWordsDrawn = Readonly<Required<FormWordsDrawing>>;

/** The words the block writes itself, in English. */
export const FORM_WORDS: FormWordsDrawn = {
  choose: "Choose…",
  required: "required",
  requiredNote: "Required",
  sent: FORM_SENT_MESSAGE,
  invalid: FORM_REFUSALS.invalid,
  closed: FORM_REFUSALS.closed,
  error: FORM_REFUSALS.error,
  refused: "Please check this answer.",
};

/** `given` words over the English ones, a blank one taken as none given. */
export function formWords(given: FormWordsDrawing | undefined): FormWordsDrawn {
  const out: Record<keyof FormWordsDrawing, string> = { ...FORM_WORDS };
  for (const key of Object.keys(FORM_WORDS) as (keyof FormWordsDrawing)[]) {
    const word = given?.[key];
    if (typeof word === "string" && word.trim() !== "") out[key] = word;
  }
  return out;
}

/**
 * The form's stack: its body (every message but the sent one, its fields and
 * its button) and its sent message, drawn in one grid cell, so the stack is
 * as tall as the taller of the two.
 */
const STACK_ATTRIBUTE = "data-nx-form-stack";

/** The form's body, the first part of its stack. */
const BODY_ATTRIBUTE = "data-nx-form-body";

/**
 * The rules that hide every message but the one a send came back to, and
 * hide the fields once it was sent. Hoisted and deduped to one copy per page
 * (`<style href>` with `precedence`), and carried by every form, so a form
 * never reaches a page without them.
 *
 * Hidden by this rule rather than by the `hidden` attribute: a host reset
 * such as Tailwind's Preflight makes `[hidden]` `display: none !important`
 * inside a cascade layer, which no rule of the page's can then override, so
 * a message drawn `hidden` would never show. A sent message stands in the
 * form's body's place: the two share one cell of the form's stack, and the
 * body, hidden by `visibility`, keeps its room. The stack is as tall as the
 * taller of the two, so nothing below a long form moves when the message
 * replaces its fields (no layout shift), and a long message on a short form
 * makes room for itself. The form's own position and display are left to
 * its author. Hidden by `visibility`, the fields are also out of reach of a
 * keyboard and a screen reader. The body lays its parts out as the form's
 * grid did, the form's own gap included. A field's refusal shows only when
 * the address names it.
 */
export const FORM_RESULT_CSS: string = [
  "[data-nx-form-result]:not(:target){display:none}",
  "[data-nx-form-refusal]:not(:target){display:none}",
  `[${STACK_ATTRIBUTE}]{display:grid;gap:inherit}`,
  `[${STACK_ATTRIBUTE}]>*{grid-area:1/1;min-width:0}`,
  `[${BODY_ATTRIBUTE}]{display:grid;gap:inherit}`,
  `[${STACK_ATTRIBUTE}]:has(>[data-nx-form-result="sent"]:target)>[${BODY_ATTRIBUTE}]{visibility:hidden}`,
  // Whatever a provider's script adds to the form itself, outside its
  // stack, is hidden with the fields too, keeping its room as they do.
  `form:has(>[${STACK_ATTRIBUTE}]>[data-nx-form-result="sent"]:target)>:not([${STACK_ATTRIBUTE}]){visibility:hidden}`,
].join("");

/**
 * The form's stack: `body` and the sent message in one grid cell
 * (`FORM_RESULT_CSS`).
 */
export function drawStack(
  body: ReactNode,
  sent: ReactElement | undefined
): ReactElement {
  return (
    <div {...{ [STACK_ATTRIBUTE]: "" }}>
      <div {...{ [BODY_ATTRIBUTE]: "" }}>{body}</div>
      {sent}
    </div>
  );
}

/** The key the result rules are hoisted under, once per page. */
export const FORM_RESULT_STYLE_KEY = "nx-form-results";

/**
 * The field types a form always draws alone, taking a whole row whatever
 * width they set. No control the block draws is one of them; they are named
 * because the one width rule every surface follows names them, and the
 * block's test runs that rule's shared cases.
 */
export const FORM_WHOLE_ROW_TYPES: ReadonlySet<string> = new Set([
  "group",
  "repeater",
  "array",
  "blocks",
  "component",
  "richText",
]);

/** What the width rule reads of a field: its type and width. */
type Placed = Readonly<{ type: string; width?: unknown }>;

/**
 * A field's share of its row, 0-100: its width ("50%"), or 100 where it has
 * none, it cannot be read, or the field always takes a whole row.
 */
function formRowShare(field: Placed): number {
  if (FORM_WHOLE_ROW_TYPES.has(field.type)) return 100;
  const match =
    typeof field.width === "string"
      ? /^(\d+(?:\.\d+)?)%$/.exec(field.width.trim())
      : null;
  const share = match ? Number(match[1]) : 100;
  return share > 0 && share <= 100 ? share : 100;
}

/**
 * The items in rows, each placed as `placedOf` reads it, by the width rule
 * every surface that draws a form follows: fields flow in order and share a
 * row while their shares fit in it; one that would not fit starts the next;
 * a full-width field and a whole-row type take a row of their own.
 *
 * An item `placedOf` reads as `null` takes no room (a hidden input): it
 * stays in the row being filled, in its place, or stands alone.
 */
export function formRows<T>(
  items: readonly T[],
  placedOf: (item: T) => Placed | null
): T[][] {
  const rows: T[][] = [];
  let row: T[] = [];
  let used = 0;
  const close = () => {
    if (row.length > 0) rows.push(row);
    row = [];
    used = 0;
  };
  for (const item of items) {
    const placed = placedOf(item);
    if (placed === null) {
      if (row.length > 0) row.push(item);
      else rows.push([item]);
      continue;
    }
    const share = formRowShare(placed);
    if (share >= 100 || used + share > 100) close();
    if (share >= 100) {
      rows.push([item]);
      continue;
    }
    row.push(item);
    used += share;
  }
  close();
  return rows;
}

/**
 * A row's columns, each as wide as its field's share; a row that does not
 * fill the width keeps the rest empty, so a lone 50% field is half wide.
 */
function formRowColumns(shares: readonly number[]): string {
  const used = shares.reduce((sum, share) => sum + share, 0);
  const tracks = used < 100 ? [...shares, 100 - used] : shares;
  return tracks.map(share => `${share}fr`).join(" ");
}

/**
 * How a row of fields sits: side by side, each column its field's share,
 * once the form is 640 px wide or more (`nx-form` is the form itself), and
 * one under another below that. The row takes the form's own gap between
 * its fields, so a form's Style settings space a row as they space the
 * form. Drawn only by a form that has a row, so a form whose fields are all
 * full width is drawn exactly as before.
 */
export const FORM_ROW_CSS: string = [
  // A container's own width cannot come from its content, so a form sized by
  // its content (a flex item in a row, say) keeps a floor rather than
  // collapsing: the room it has, up to 20rem, where its fields stack.
  "form[data-nx-form-widths]{container:nx-form/inline-size;min-inline-size:min(100%,20rem)}",
  "[data-nx-form-row]{display:grid;gap:inherit;align-items:start}",
  "[data-nx-form-row]>*{min-width:0}",
  "@container nx-form (min-width:640px){[data-nx-form-row]{grid-template-columns:var(--nx-form-row)}}",
].join("");

/** The key the row rules are hoisted under, once per page. */
export const FORM_ROW_STYLE_KEY = "nx-form-rows";

/**
 * The form's fields, drawn in rows by their widths. A full-width field is
 * drawn alone, as a form drew it before widths; a row of several, or one
 * field at part of the width, is one element holding them. A hidden input
 * takes no room: it never splits a row, and is drawn as one of the form's
 * own children, right after the row it came in. A provider's script may
 * draw something visible beside its hidden input (a bot check's widget, put
 * just after it), which would otherwise land in a row's narrow column.
 * `rows` says whether any row element is drawn, so the form draws the row
 * rules only then.
 */
export function drawFieldRows(
  fields: readonly FormFieldDrawing[],
  {
    stem,
    partClass,
    pictures = NO_PICTURES,
    words = FORM_WORDS,
    sending = false,
  }: {
    stem: string;
    partClass: (part: string) => string;
    /** The choices' pictures, read ahead (`choicePicturesOf`). */
    pictures?: ChoicePictures;
    /** The words the block writes itself; English where absent. */
    words?: FormWordsDrawn;
    /** The form posts to its own page (`SendingForm`). */
    sending?: boolean;
  }
): { drawn: ReactElement[]; rows: boolean; choices: boolean } {
  const items = fields.map((field, index) => ({ field, index }));
  const takesRoom = (each: (typeof items)[number]) =>
    each.field.kind !== "hidden";
  let rows = false;
  const drawn = formRows(items, each =>
    takesRoom(each) ? { type: each.field.kind, width: each.field.width } : null
  ).flatMap(row => {
    const draw = (each: (typeof items)[number]) =>
      drawField(each.field, {
        id: `${stem}-field-${each.index}`,
        partClass,
        pictures,
        words,
        // The fragment a send refused for this field comes back to.
        refusalId: formRefusalId(stem, each.index),
        ...(sending ? { sending } : {}),
      });
    const placed = row.filter(takesRoom);
    const shares = placed.map(each =>
      formRowShare({ type: each.field.kind, width: each.field.width })
    );
    // A full-width field alone is drawn as before; a field at part of the
    // width, even alone, takes its share of a row, as every surface draws it.
    if (placed.length === 0) return row.map(draw);
    if (placed.length === 1 && shares[0] >= 100) return row.map(draw);
    rows = true;
    const columns = formRowColumns(shares);
    return [
      <div
        key={`${stem}-row-${placed[0].index}`}
        data-nx-form-row=""
        style={{ "--nx-form-row": columns } as CSSProperties}
      >
        {placed.map(draw)}
      </div>,
      // Out of the row, so whatever a script draws after one is the form's
      // own child, across the form, not a grid item in a column.
      ...row.filter(each => !takesRoom(each)).map(draw),
    ];
  });
  return { drawn, rows, choices: fields.some(drawsChoiceExtras) };
}

/**
 * The id of the control a link to the field at `index` moves to: its own
 * control's, or a group's first choice's.
 */
export function formControlId(
  stem: string,
  field: FormFieldDrawing,
  index: number
): string {
  const id = `${stem}-field-${index}`;
  if (!drawsChoices(field)) return id;
  return (field.options ?? []).length > 0 ? `${id}-0` : `${id}-other-choice`;
}

/** The id of the message for `outcome`, which the receiver's fragment names. */
function formResultId(anchor: string, outcome: FormOutcome): string {
  return `form-${anchor}-${outcome}`;
}

/**
 * The id of the field at `index`'s refusal, which the receiver's fragment
 * names when a send is refused for that field.
 */
function formRefusalId(anchor: string, index: number): string {
  return `${formResultId(anchor, "invalid")}-${index}`;
}

/** What drawing one field needs beyond the field itself. */
export interface FieldDrawArgs {
  /** The id its control is drawn with; its help and error ids follow it. */
  readonly id: string;
  readonly partClass: (part: string) => string;
  /** The choices' pictures, read ahead; none where absent. */
  readonly pictures?: ChoicePictures;
  /** The words the block writes itself; English where absent. */
  readonly words?: FormWordsDrawn;
  /** The id its refusal is drawn with; none drawn where absent. */
  readonly refusalId?: string;
  /**
   * The form posts to its own page, which draws a refused post's answers
   * and reasons into it (`SendingForm`): each control is drawn to take them.
   */
  readonly sending?: boolean;
}

/**
 * A control, or a group's fieldset: drawn as it is where the form posts to
 * the receiver, and, where it posts to its own page, drawn to take a refused
 * post's answer (`keep`) and, for the field `refusedFor`, its refusal.
 */
function controlOf(
  args: FieldDrawArgs,
  as: "input" | "select" | "textarea" | "fieldset",
  attributes: Record<string, unknown> & { readonly key?: string },
  {
    keep,
    refusedFor,
    children,
  }: {
    readonly keep?: KeptAnswer;
    readonly refusedFor?: string;
    readonly children?: ReactNode;
  } = {}
): ReactElement {
  const { key, ...drawn } = attributes;
  if (args.sending !== true) {
    return createElement(as, { key, ...drawn }, children);
  }
  return (
    <KeptControl
      key={key}
      as={as}
      attributes={drawn}
      {...(keep === undefined ? {} : { keep })}
      {...(refusedFor === undefined ? {} : { refusedFor })}
      {...(args.refusalId === undefined ? {} : { refusalId: args.refusalId })}
    >
      {children}
    </KeptControl>
  );
}

/**
 * The pictures a form's choices are drawn with, read before the form is
 * drawn: each image by its media id and each icon by its id, `null` where
 * it can't be read, so that choice draws its label alone.
 */
export interface ChoicePictures {
  readonly images: ReadonlyMap<string, ResolvedMedia | null>;
  readonly icons: ReadonlyMap<string, ResolvedIcon | null>;
}

/** No pictures read: every choice draws its label alone. */
const NO_PICTURES: ChoicePictures = { images: new Map(), icons: new Map() };

/** One choice as a field describes it. */
type ChoiceOption = NonNullable<FormFieldDrawing["options"]>[number];

/**
 * The media ids and icon ids a form's choices draw, for the page to read
 * before it draws them: only those of a radio or a checkbox group, where a
 * picture is drawn.
 */
export function choicePictureIds(fields: readonly FormFieldDrawing[]): {
  readonly images: readonly string[];
  readonly icons: readonly string[];
} {
  const images = new Set<string>();
  const icons = new Set<string>();
  for (const field of fields) {
    if (!drawsChoices(field)) continue;
    for (const option of field.options ?? []) {
      if (nonEmpty(option.image)) images.add(option.image);
      else if (nonEmpty(option.icon)) icons.add(option.icon);
    }
  }
  return { images: [...images], icons: [...icons] };
}

/** Text with something in it. */
function nonEmpty(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

/** Whether a field is drawn as a group of radios or checkboxes. */
function drawsChoices(field: FormFieldDrawing): boolean {
  return (
    field.kind === "radio" ||
    (field.kind === "checkbox" && field.options !== undefined)
  );
}

/** A choice field's layout, where it is anything but one under another. */
function laidOut(field: FormFieldDrawing): ChoiceLayout | undefined {
  return field.layout === "2-columns" ||
    field.layout === "3-columns" ||
    field.layout === "inline"
    ? field.layout
    : undefined;
}

type ChoiceLayout = "2-columns" | "3-columns" | "inline";

/** Whether a choice field draws a picture with any of its choices. */
function pictured(field: FormFieldDrawing): boolean {
  return (field.options ?? []).some(
    option => nonEmpty(option.image) || nonEmpty(option.icon)
  );
}

/**
 * Whether a field draws its choices in a wrapper the choice rules lay out:
 * a layout, or pictures. A field with neither is drawn exactly as before.
 */
function drawsChoiceExtras(field: FormFieldDrawing): boolean {
  return (
    drawsChoices(field) &&
    (laidOut(field) !== undefined || pictured(field) || shuffled(field))
  );
}

/** Whether a field's choices are put in a new order by its provider's script. */
function shuffled(field: FormFieldDrawing): boolean {
  return drawsChoices(field) && field.shuffle === true;
}

/**
 * How a field's choices sit and how a picture card shows it is chosen, with
 * no script. Columns from 640 px of form width, as fields share a row; one
 * under another below. A row of choices wraps, each choice whole. A chosen
 * card's border takes the site's primary colour and grows, and a card whose
 * control has keyboard focus draws a ring in the text colour, so neither is
 * said by colour alone and both read in light and dark. Hoisted once per
 * page, drawn only by a form with such a field.
 */
export const FORM_CHOICE_CSS: string = [
  // The container the columns read; a form with a row of fields sets it too.
  "form[data-nx-form-choices]{container:nx-form/inline-size;min-inline-size:min(100%,20rem)}",
  "[data-nx-choices]{display:grid;gap:0.5rem 1rem;align-items:stretch}",
  "[data-nx-choices]>*{min-width:0}",
  '@container nx-form (min-width:640px){[data-nx-choices="2-columns"]{grid-template-columns:repeat(2,minmax(0,1fr))}[data-nx-choices="3-columns"]{grid-template-columns:repeat(3,minmax(0,1fr))}}',
  '[data-nx-choices="inline"]{display:flex;flex-wrap:wrap;gap:0.5rem 1.5rem;align-items:center}',
  '[data-nx-choices="inline"]>*{flex:0 1 auto}',
  "[data-nx-choice-card] img{display:block;max-width:100%;height:auto;border-radius:4px}",
  "[data-nx-choice-card]:has(:checked){border-color:var(--site-color-primary,currentColor);box-shadow:inset 0 0 0 1px var(--site-color-primary,currentColor)}",
  "[data-nx-choice-card]:has(:focus-visible){outline:2px solid var(--site-color-text,currentColor);outline-offset:2px}",
  // A shuffled list is out of sight until its provider's script has put it
  // in order, so it never shows one order and then another; only on a
  // screen, only where scripts run, and shown after a moment in the order
  // given if the script never does. The script reveals it from its own
  // shadow root, never by changing these nodes.
  "@media screen and (scripting:enabled){[data-nx-shuffle]{opacity:0;animation:nx-choices-ordered 0s 1.5s forwards}}",
  "@keyframes nx-choices-ordered{to{opacity:1}}",
].join("");

/** The key the choice rules are hoisted under, once per page. */
export const FORM_CHOICE_STYLE_KEY = "nx-form-choices";

/** A `data-*` name a provider may write: lower case words, never ours. */
const PROVIDER_DATA = /^[a-z][a-z0-9-]{0,40}$/;

/** A provider's opaque values as `data-*` attributes, the page builder's own names refused. */
function providerData(
  field: FormFieldDrawing
): Readonly<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(field.provider ?? {})) {
    if (!PROVIDER_DATA.test(key) || key.startsWith("nx-")) continue;
    if (typeof value === "string") out[`data-${key}`] = value;
  }
  return out;
}

/** The label's words, with the required marks. */
function labelWords(
  field: FormFieldDrawing,
  { partClass, words = FORM_WORDS }: FieldDrawArgs
): ReactNode {
  return (
    <>
      {field.label}
      {field.required === true ? (
        <>
          {/* Decoration: " (required)" says it to a screen reader. */}
          <span aria-hidden="true"> *</span>
          <span className={partClass("spoken")}>{` (${words.required})`}</span>
        </>
      ) : null}
    </>
  );
}

/** The ids a control is described by: its help and its error slot. */
function describedBy(field: FormFieldDrawing, id: string): string {
  return [
    ...(field.help === undefined || field.help === "" ? [] : [`${id}-help`]),
    `${id}-error`,
  ].join(" ");
}

/** The help line and the error slot every field ends with. */
function fieldEnd(field: FormFieldDrawing, args: FieldDrawArgs): ReactNode {
  const { id, partClass } = args;
  return (
    <>
      {field.help === undefined || field.help === "" ? null : (
        <p id={`${id}-help`} className={partClass("help")}>
          {field.help}
        </p>
      )}
      {/*
        Empty and hidden: a provider's own script, sending without a reload,
        writes the reason it refused this field here and shows it. Named by the
        control's `aria-describedby`, so a screen reader reads it with it.
      */}
      <p
        id={`${id}-error`}
        className={partClass("error")}
        data-nx-form-error=""
        hidden
      />
      {refusalLine(field, args)}
    </>
  );
}

/**
 * Why the field was refused, hidden (`FORM_RESULT_CSS`) until a send with
 * no script comes back naming it. Focus lands on it then (`tabindex="-1"`),
 * and a screen reader hears the field's label before the reason. Named by
 * no control's `aria-describedby`: a description names hidden text too, and
 * every control would then say it was refused.
 */
function refusalLine(field: FormFieldDrawing, args: FieldDrawArgs): ReactNode {
  const { refusalId, partClass, words = FORM_WORDS } = args;
  if (refusalId === undefined) return null;
  // On a form posting to its own page, in sight only after a post refused
  // for the field, and named by its control's `aria-describedby` then.
  if (args.sending === true) {
    return (
      <FieldRefusal
        name={field.name}
        id={refusalId}
        className={partClass("error")}
        {...(field.refusal === undefined ? {} : { refusal: field.refusal })}
        refused={words.refused}
      />
    );
  }
  const reason =
    field.refusal === undefined || field.refusal.trim() === ""
      ? words.refused
      : field.refusal;
  return (
    <p
      id={refusalId}
      className={partClass("error")}
      data-nx-form-refusal=""
      tabIndex={-1}
    >
      <span className={partClass("spoken")}>{`${field.label}: `}</span>
      {reason}
    </p>
  );
}

/** The attributes a text-like control takes from its field. */
function constraints(field: FormFieldDrawing): Record<string, unknown> {
  return {
    ...(field.placeholder === undefined || field.placeholder === ""
      ? {}
      : { placeholder: field.placeholder }),
    ...(field.min === undefined ? {} : { min: field.min }),
    ...(field.max === undefined ? {} : { max: field.max }),
    ...(field.pattern === undefined || field.pattern === ""
      ? {}
      : { pattern: field.pattern }),
  };
}

/** The option values a field starts on: its default, as a list. */
function defaultsOf(field: FormFieldDrawing): readonly string[] {
  const value = field.defaultValue;
  if (typeof value === "string") return value === "" ? [] : [value];
  return Array.isArray(value) ? value : [];
}

/**
 * The text a text-like control starts with, where its author set one. A file
 * control starts empty whatever is set: a browser chooses no file for anyone.
 */
function textDefault(field: FormFieldDrawing): Record<string, unknown> {
  return typeof field.defaultValue === "string" &&
    field.defaultValue !== "" &&
    field.kind !== "file"
    ? { defaultValue: field.defaultValue }
    : {};
}

/**
 * A choice's description and the id it is drawn under, or `undefined` for a
 * choice with none, which is drawn exactly as one always was.
 */
function describedChoice(
  option: NonNullable<FormFieldDrawing["options"]>[number],
  stem: string
): { readonly id: string; readonly words: string } | undefined {
  const words = option.description?.trim() ?? "";
  return words === "" ? undefined : { id: `${stem}-description`, words };
}

/** A Choice, or a provider's group of checkboxes: a fieldset of options. */
function drawChoices(
  field: FormFieldDrawing,
  args: FieldDrawArgs
): ReactElement {
  const { id, partClass } = args;
  const type = field.kind === "radio" ? "radio" : "checkbox";
  const cards = pictured(field);
  const choices = [
    ...(field.options ?? []).map((option, index) =>
      drawChoice(field, option, { ...args, id: `${id}-${index}` }, type, cards)
    ),
    ...(field.other === undefined ? [] : [drawOther(field, args, type)]),
  ];
  const layout = laidOut(field);
  return controlOf(
    args,
    "fieldset",
    {
      key: id,
      className: partClass("field"),
      "aria-describedby": describedBy(field, id),
      ...providerData(field),
    },
    {
      refusedFor: field.name,
      children: (
        <>
          <legend>{labelWords(field, args)}</legend>
          {/*
        Laid out by the choice rules where the field asks for columns, a row,
        pictures or a shuffle; drawn as before otherwise.
      */}
          {drawsChoiceExtras(field) ? (
            <div
              data-nx-choices={layout ?? "list"}
              {...(shuffled(field) ? { "data-nx-shuffle": "" } : {})}
            >
              {choices}
            </div>
          ) : (
            choices
          )}
          {fieldEnd(field, args)}
        </>
      ),
    }
  );
}

/**
 * Whether the browser itself asks for a pick: a required radio group's, but
 * not one offering Other, whose box may hold the answer with nothing picked,
 * which the browser would refuse before it is sent. Its provider checks the
 * requirement then, and the label says "(required)" either way.
 */
function nativelyRequired(
  field: FormFieldDrawing,
  type: "radio" | "checkbox"
): boolean {
  return (
    type === "radio" && field.required === true && field.other === undefined
  );
}

/**
 * One choice: its control and its words, with its description under them
 * and, as a card, its picture above them. `args.id` is the choice's own.
 */
function drawChoice(
  field: FormFieldDrawing,
  option: ChoiceOption,
  args: FieldDrawArgs,
  type: "radio" | "checkbox",
  card: boolean
): ReactElement {
  const { id, partClass } = args;
  const description = describedChoice(option, id);
  const picture = card ? pictureOf(option, args) : null;
  const input = controlOf(
    args,
    "input",
    {
      // What a link to the field, from the summary of refusals, moves to,
      // on a form that draws one.
      ...(args.sending === true ? { id } : {}),
      type,
      name: field.name,
      value: option.value,
      className: partClass("tick"),
      ...(description === undefined
        ? {}
        : { "aria-describedby": description.id }),
      // Ticked where the form's author made it the default.
      ...(defaultsOf(field).includes(option.value)
        ? { defaultChecked: true }
        : {}),
      // One required radio makes the group required, which the browser
      // checks. A group of checkboxes cannot say "at least one" without
      // script, so its provider checks that on the server.
      required: nativelyRequired(field, type),
    },
    { keep: { kind: "checked", name: field.name, value: option.value } }
  );
  const words =
    description === undefined && picture === null ? (
      option.label
    ) : (
      <span className={partClass("choice-label")}>
        {picture}
        {option.label}
        {description === undefined ? null : (
          /*
            Inside the label, so pressing it picks the choice too; hidden
            from the label's words and named by the control's
            `aria-describedby`, so a screen reader says it once, as the
            choice's description.
          */
          <span
            id={description.id}
            className={partClass("choice-description")}
            aria-hidden="true"
          >
            {description.words}
          </span>
        )}
      </span>
    );
  const kept = keptMark(field, option);
  if (!card) {
    return (
      <label key={id} className={partClass("choice")} {...kept}>
        {input}
        {words}
      </label>
    );
  }
  // A card: the whole of it picks the choice, the control kept in sight so
  // the choice says it is chosen by more than its border.
  return (
    <label
      key={id}
      className={partClass("choice-card")}
      data-nx-choice-card=""
      {...kept}
    >
      {input}
      {words}
    </label>
  );
}

/**
 * A choice held at its place by the provider's script while the others move,
 * marked only in a shuffled list, so any other is drawn as it always was.
 */
function keptMark(
  field: FormFieldDrawing,
  option: ChoiceOption
): { "data-nx-choice-kept"?: "" } {
  return shuffled(field) && option.keepInPlace === true
    ? { "data-nx-choice-kept": "" }
    : {};
}

/**
 * A choice's picture, read ahead: its image, drawn as decoration since its
 * label names it, or its icon. `null` where it has none, or it can't be
 * read, so the choice draws its label alone rather than a broken image.
 */
function pictureOf(option: ChoiceOption, args: FieldDrawArgs): ReactNode {
  const { partClass, pictures = NO_PICTURES } = args;
  const drawn = nonEmpty(option.image)
    ? imageOf(pictures.images.get(option.image) ?? null)
    : nonEmpty(option.icon)
      ? iconOf(pictures.icons.get(option.icon) ?? null)
      : null;
  if (drawn === null) return null;
  return (
    <span className={partClass("choice-picture")} aria-hidden="true">
      {drawn}
    </span>
  );
}

/** A choice's image as read, decoration only, or `null` where it can't be read. */
function imageOf(image: ResolvedMedia | null): ReactElement | null {
  if (image === null || image.url === "") return null;
  return (
    <img
      src={image.url}
      alt=""
      {...(image.width === undefined ? {} : { width: image.width })}
      {...(image.height === undefined ? {} : { height: image.height })}
      loading="lazy"
      decoding="async"
    />
  );
}

/** A choice's icon as read, or `null` where the page doesn't draw it. */
function iconOf(icon: ResolvedIcon | null): ReactElement | null {
  return icon === null ? null : renderIconSvg(icon);
}

/**
 * The "Other" choice, last: its control and words, and the box for the
 * visitor's own answer beside it, always shown, so it works with no script.
 * The box is named by the choice's words. What was typed is the provider's to
 * fold into the answer.
 */
function drawOther(
  field: FormFieldDrawing,
  args: FieldDrawArgs,
  type: "radio" | "checkbox"
): ReactElement {
  const { id, partClass } = args;
  const other = field.other;
  if (other === undefined) return <></>;
  const wordsId = `${id}-other`;
  return (
    <div
      key={wordsId}
      className={partClass("choice-other")}
      data-nx-choice-other=""
    >
      <label className={partClass("choice")}>
        {controlOf(
          args,
          "input",
          {
            ...(args.sending === true ? { id: `${wordsId}-choice` } : {}),
            type,
            name: field.name,
            value: other.value,
            className: partClass("tick"),
            ...(defaultsOf(field).includes(other.value)
              ? { defaultChecked: true }
              : {}),
            required: nativelyRequired(field, type),
          },
          { keep: { kind: "checked", name: field.name, value: other.value } }
        )}
        <span id={wordsId}>{other.label}</span>
      </label>
      {controlOf(
        args,
        "input",
        {
          type: "text",
          name: other.textName,
          className: partClass("control"),
          "aria-labelledby": wordsId,
          ...(other.placeholder === undefined || other.placeholder === ""
            ? {}
            : { placeholder: other.placeholder }),
          // The browser stops a longer answer, which the provider would refuse.
          ...(other.maxLength === undefined || other.maxLength < 1
            ? {}
            : { maxLength: other.maxLength }),
        },
        { keep: { kind: "text", name: other.textName } }
      )}
    </div>
  );
}

/** A lone checkbox, its label beside it: a yes the visitor ticks. */
function drawCheckbox(
  field: FormFieldDrawing,
  args: FieldDrawArgs
): ReactElement {
  const { id, partClass } = args;
  return (
    <div key={id} className={partClass("field")}>
      <label className={partClass("choice")} htmlFor={id}>
        {controlOf(
          args,
          "input",
          {
            id,
            type: "checkbox",
            name: field.name,
            value: "yes",
            className: partClass("tick"),
            ...(field.defaultValue === true ? { defaultChecked: true } : {}),
            required: field.required === true,
            "aria-describedby": describedBy(field, id),
            ...providerData(field),
          },
          {
            keep: { kind: "checked", name: field.name, value: "yes" },
            refusedFor: field.name,
          }
        )}
        {labelWords(field, args)}
      </label>
      {fieldEnd(field, args)}
    </div>
  );
}

/**
 * What a file control states: the types it takes, and whether it picks
 * several. A plain form post sends the files themselves (`multipart`).
 */
function fileLimits(field: FormFieldDrawing): Record<string, unknown> {
  return {
    ...(field.accept === undefined ? {} : { accept: field.accept }),
    ...(field.maxFiles !== undefined && field.maxFiles > 1
      ? { multiple: true }
      : {}),
  };
}

/** The attributes every labelled control shares. */
type SharedControl = Record<string, unknown> & { readonly id: string };

/**
 * A Dropdown: on its default where it has one; otherwise on its empty first
 * choice, or, with none (`startEmpty: false`), on its first option, as a
 * browser starts it. The empty choice is worded by the field's placeholder,
 * "Choose…" without one.
 */
function drawSelect(
  field: FormFieldDrawing,
  shared: SharedControl,
  args: FieldDrawArgs
): ReactElement {
  const { choose } = args.words ?? FORM_WORDS;
  const chosen = defaultsOf(field)[0];
  const empty = field.startEmpty !== false;
  const words =
    field.placeholder === undefined || field.placeholder === ""
      ? choose
      : field.placeholder;
  const start =
    chosen !== undefined
      ? { defaultValue: chosen }
      : empty
        ? { defaultValue: "" }
        : {};
  return controlOf(
    args,
    "select",
    { ...shared, ...start },
    {
      keep: { kind: "chosen", name: field.name },
      refusedFor: field.name,
      children: (
        <>
          {/* Empty, so a required Dropdown left on it is refused by the browser. */}
          {empty ? <option value="">{words}</option> : null}
          {(field.options ?? []).map((option, index) => (
            <option key={`${shared.id}-${index}`} value={option.value}>
              {option.label}
            </option>
          ))}
        </>
      ),
    }
  );
}

/** The control a labelled field draws: a select, a textarea or an input. */
function control(field: FormFieldDrawing, args: FieldDrawArgs): ReactElement {
  const { id, partClass } = args;
  const shared = {
    id,
    name: field.name,
    required: field.required === true,
    className: partClass("control"),
    "aria-describedby": describedBy(field, id),
    ...providerData(field),
  };
  if (field.kind === "select") return drawSelect(field, shared, args);
  // A file is never drawn again: a browser lets no page choose one.
  const kept =
    field.kind === "file"
      ? { refusedFor: field.name }
      : {
          keep: { kind: "text", name: field.name } as const,
          refusedFor: field.name,
        };
  if (field.kind === "textarea") {
    return controlOf(
      args,
      "textarea",
      { ...shared, ...constraints(field), ...textDefault(field), rows: 4 },
      kept
    );
  }
  return controlOf(
    args,
    "input",
    {
      ...shared,
      type: field.kind,
      ...constraints(field),
      ...textDefault(field),
      // Any number, a fraction too, as the receiver takes it: without this
      // the browser allows whole numbers only.
      ...(field.kind === "number" ? { step: "any" } : {}),
      ...(field.kind === "file" ? fileLimits(field) : {}),
    },
    kept
  );
}

/** One field, drawn for its kind. */
function drawField(field: FormFieldDrawing, args: FieldDrawArgs): ReactElement {
  const { id, partClass } = args;
  if (field.kind === "hidden") {
    return (
      <input
        key={id}
        type="hidden"
        name={field.name}
        value=""
        {...providerData(field)}
      />
    );
  }
  if (drawsChoices(field)) return drawChoices(field, args);
  if (field.kind === "checkbox") return drawCheckbox(field, args);
  return (
    <div key={id} className={partClass("field")}>
      <label htmlFor={id}>{labelWords(field, args)}</label>
      {control(field, args)}
      {fieldEnd(field, args)}
    </div>
  );
}

/**
 * The four messages a send can come back to, the sent one apart from the
 * others (`drawStack` draws it beside the form's body), hidden (`FORM_RESULT_CSS`)
 * until the address's fragment names one. Each takes focus when it is the fragment's target
 * (`tabindex="-1"`), so a keyboard and a screen reader land on the answer.
 */
export function drawResults(args: {
  readonly anchor: string;
  readonly sentMessage: string;
  readonly partClass: (part: string) => string;
  /** The refusals' words; English where absent. */
  readonly words?: FormWordsDrawn;
  /**
   * The form posts to its own page, whose summary of refusals stands for
   * the refusal message (`SendingForm`).
   */
  readonly sending?: boolean;
}): { readonly sent: ReactElement; readonly others: ReactElement[] } {
  const words = args.words ?? FORM_WORDS;
  const outcomes =
    args.sending === true
      ? FORM_OUTCOMES.filter(outcome => outcome !== "invalid")
      : FORM_OUTCOMES;
  const drawn = (outcome: FormOutcome): ReactElement => (
    <div
      key={`result-${outcome}`}
      id={formResultId(args.anchor, outcome)}
      className={args.partClass("message")}
      data-nx-form-result={outcome}
      tabIndex={-1}
    >
      {outcome === "sent" ? args.sentMessage : words[outcome]}
    </div>
  );
  // The sent one stands apart, beside the form's body (`drawStack`).
  return {
    sent: drawn("sent"),
    others: outcomes.filter(outcome => outcome !== "sent").map(drawn),
  };
}
