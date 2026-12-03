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
 * @module blocks/form-draw
 */
import type { CSSProperties, ReactElement, ReactNode } from "react";

import type { FormFieldDrawing } from "../context";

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

/**
 * The rules that hide every message but the one a send came back to, and
 * hide the fields once it was sent. Hoisted and deduped to one copy per page
 * (`<style href>` with `precedence`), and carried by every form, so a form
 * never reaches a page without them.
 *
 * Hidden by this rule rather than by the `hidden` attribute: a host reset
 * such as Tailwind's Preflight makes `[hidden]` `display: none !important`
 * inside a cascade layer, which no rule of the page's can then override, so
 * a message drawn `hidden` would never show. A sent message hides every
 * other part of its form, so it stands in the form's place.
 */
export const FORM_RESULT_CSS: string = [
  "[data-nx-form-result]:not(:target){display:none}",
  'form:has(>[data-nx-form-result="sent"]:target)>:not([data-nx-form-result="sent"]){display:none}',
].join("");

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
  { stem, partClass }: { stem: string; partClass: (part: string) => string }
): { drawn: ReactElement[]; rows: boolean } {
  const items = fields.map((field, index) => ({ field, index }));
  const takesRoom = (each: (typeof items)[number]) =>
    each.field.kind !== "hidden";
  let rows = false;
  const drawn = formRows(items, each =>
    takesRoom(each) ? { type: each.field.kind, width: each.field.width } : null
  ).flatMap(row => {
    const draw = (each: (typeof items)[number]) =>
      drawField(each.field, { id: `${stem}-field-${each.index}`, partClass });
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
  return { drawn, rows };
}

/** The id of the message for `outcome`, which the receiver's fragment names. */
function formResultId(anchor: string, outcome: FormOutcome): string {
  return `form-${anchor}-${outcome}`;
}

/** What drawing one field needs beyond the field itself. */
export interface FieldDrawArgs {
  /** The id its control is drawn with; its help and error ids follow it. */
  readonly id: string;
  readonly partClass: (part: string) => string;
}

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
  partClass: FieldDrawArgs["partClass"]
): ReactNode {
  return (
    <>
      {field.label}
      {field.required === true ? (
        <>
          {/* Decoration: " (required)" says it to a screen reader. */}
          <span aria-hidden="true"> *</span>
          <span className={partClass("spoken")}> (required)</span>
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
function fieldEnd(
  field: FormFieldDrawing,
  { id, partClass }: FieldDrawArgs
): ReactNode {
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
    </>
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
  return (
    <fieldset
      key={id}
      className={partClass("field")}
      aria-describedby={describedBy(field, id)}
      {...providerData(field)}
    >
      <legend>{labelWords(field, partClass)}</legend>
      {(field.options ?? []).map((option, index) => {
        const description = describedChoice(option, `${id}-${index}`);
        return (
          <label key={`${id}-${index}`} className={partClass("choice")}>
            <input
              type={type}
              name={field.name}
              value={option.value}
              className={partClass("tick")}
              {...(description === undefined
                ? {}
                : { "aria-describedby": description.id })}
              // Ticked where the form's author made it the default.
              {...(defaultsOf(field).includes(option.value)
                ? { defaultChecked: true }
                : {})}
              // One required radio makes the group required, which the browser
              // checks. A group of checkboxes cannot say "at least one" without
              // script, so its provider checks that on the server.
              required={type === "radio" && field.required === true}
            />
            {description === undefined ? (
              option.label
            ) : (
              <span className={partClass("choice-label")}>
                {option.label}
                {/*
                Inside the label, so pressing it picks the choice too; hidden
                from the label's words and named by the control's
                `aria-describedby`, so a screen reader says it once, as the
                choice's description.
              */}
                <span
                  id={description.id}
                  className={partClass("choice-description")}
                  aria-hidden="true"
                >
                  {description.words}
                </span>
              </span>
            )}
          </label>
        );
      })}
      {fieldEnd(field, args)}
    </fieldset>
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
        <input
          id={id}
          type="checkbox"
          name={field.name}
          value="yes"
          className={partClass("tick")}
          {...(field.defaultValue === true ? { defaultChecked: true } : {})}
          required={field.required === true}
          aria-describedby={describedBy(field, id)}
          {...providerData(field)}
        />
        {labelWords(field, partClass)}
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
  shared: SharedControl
): ReactElement {
  const chosen = defaultsOf(field)[0];
  const empty = field.startEmpty !== false;
  const words =
    field.placeholder === undefined || field.placeholder === ""
      ? "Choose…"
      : field.placeholder;
  const start =
    chosen !== undefined
      ? { defaultValue: chosen }
      : empty
        ? { defaultValue: "" }
        : {};
  return (
    <select {...shared} {...start}>
      {/* Empty, so a required Dropdown left on it is refused by the browser. */}
      {empty ? <option value="">{words}</option> : null}
      {(field.options ?? []).map((option, index) => (
        <option key={`${shared.id}-${index}`} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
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
  if (field.kind === "select") return drawSelect(field, shared);
  if (field.kind === "textarea") {
    return (
      <textarea
        {...shared}
        {...constraints(field)}
        {...textDefault(field)}
        rows={4}
      />
    );
  }
  return (
    <input
      {...shared}
      type={field.kind}
      {...constraints(field)}
      {...textDefault(field)}
      // Any number, a fraction too, as the receiver takes it: without this
      // the browser allows whole numbers only.
      {...(field.kind === "number" ? { step: "any" } : {})}
      {...(field.kind === "file" ? fileLimits(field) : {})}
    />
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
  if (field.kind === "radio" || (field.kind === "checkbox" && field.options)) {
    return drawChoices(field, args);
  }
  if (field.kind === "checkbox") return drawCheckbox(field, args);
  return (
    <div key={id} className={partClass("field")}>
      <label htmlFor={id}>{labelWords(field, partClass)}</label>
      {control(field, args)}
      {fieldEnd(field, args)}
    </div>
  );
}

/**
 * The four messages a send can come back to, hidden (`FORM_RESULT_CSS`)
 * until the address's fragment names one. Each takes focus when it is the fragment's target
 * (`tabindex="-1"`), so a keyboard and a screen reader land on the answer.
 */
export function drawResults(args: {
  readonly anchor: string;
  readonly sentMessage: string;
  readonly partClass: (part: string) => string;
}): ReactElement[] {
  return FORM_OUTCOMES.map(outcome => (
    <div
      key={`result-${outcome}`}
      id={formResultId(args.anchor, outcome)}
      className={args.partClass("message")}
      data-nx-form-result={outcome}
      tabIndex={-1}
    >
      {outcome === "sent" ? args.sentMessage : FORM_REFUSALS[outcome]}
    </div>
  ));
}
