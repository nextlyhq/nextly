/**
 * The "Other" choice of a radio list or a set of checkboxes: which fields
 * offer it, what a post sends for it, and which answers are kept.
 *
 * The answer kept is what the visitor typed, so a send reads as they wrote it
 * in the submissions list, an email and an export, and a set of checkboxes
 * keeps it beside its picks. A form sent with no script sends the Other tick
 * (`OTHER_VALUE`) and its box (`otherTextName`) apart; `foldOtherAnswer`
 * makes them that one answer before it is checked.
 *
 * @module utils/other-choice
 */
import type { AnyFormField, OtherChoice } from "../types";

/** The most a typed Other answer may hold, in characters. */
export const OTHER_ANSWER_LIMIT = 200;

/**
 * What the Other tick sends. Never kept: a post folds it into the typed
 * answer, and one with nothing typed is refused with {@link OTHER_REFUSAL}.
 */
export const OTHER_VALUE = "__other";

/** Why Other ticked with nothing typed is refused, beside its field. */
const OTHER_REFUSAL = "Please say what your other answer is.";

/** Why a typed Other answer past the limit is refused. */
const OTHER_TOO_LONG: string = `Please keep your other answer to ${String(OTHER_ANSWER_LIMIT)} characters.`;

/** The Other choice's words, its own or the defaults. */
export interface OtherChoiceWords {
  readonly label: string;
  readonly placeholder: string;
}

/** Text with something in it, or `undefined`. */
function words(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

/** The Other choice's words where its author wrote none, in English. */
const OTHER_DEFAULTS: OtherChoiceWords = {
  label: "Other",
  placeholder: "Please say",
};

/**
 * The Other choice a field offers, with its words, or `undefined`. Only a
 * radio list and a dropdown taking several (drawn as checkboxes) offer one:
 * a one-choice dropdown can't show a box beside its choice without a script.
 * Words its author left blank are `defaults`' (a page's, in its language).
 */
export function otherChoiceOf(
  field: AnyFormField,
  defaults: OtherChoiceWords = OTHER_DEFAULTS
): OtherChoiceWords | undefined {
  const raw = field as { allowMultiple?: unknown; otherChoice?: unknown };
  const offers =
    field.type === "radio" ||
    (field.type === "select" && raw.allowMultiple === true);
  if (!offers) return undefined;
  if (typeof raw.otherChoice !== "object" || raw.otherChoice === null) {
    return undefined;
  }
  const other = raw.otherChoice as OtherChoice;
  return {
    label: words(other.label) ?? defaults.label,
    placeholder: words(other.placeholder) ?? defaults.placeholder,
  };
}

/**
 * The name the Other box's words are posted under: the field's own, marked,
 * so it can never be another field's name.
 */
export function otherTextName(name: string): string {
  return `${name}:other`;
}

/**
 * A post's picks and its Other box as one answer.
 *
 * - Other ticked: what was typed takes its place, trimmed. Nothing typed
 *   keeps the tick, so the answer is refused rather than kept empty.
 * - Nothing picked, but words typed: they are the answer, as Other, since a
 *   page with no script can't tick Other as the visitor starts typing.
 * - Another choice picked and Other not ticked: the pick stands, and the box
 *   is dropped.
 */
export function foldOtherAnswer(
  picks: readonly string[],
  text: string | undefined
): readonly string[] {
  return foldOther(picks, text, OTHER_VALUE);
}

/**
 * {@link foldOtherAnswer}, the Other tick's value handed in, so it reads
 * nothing outside itself: the plugin's page script carries it as written.
 */
export function foldOther(
  picks: readonly string[],
  text: string | undefined,
  otherValue: string
): readonly string[] {
  const typed = text?.trim() ?? "";
  if (picks.includes(otherValue)) {
    return typed === ""
      ? picks
      : picks.map(pick => (pick === otherValue ? typed : pick));
  }
  if (picks.length === 0 && typed !== "") return [typed];
  return picks;
}

/**
 * What a post sent for a field, as the server reads it: the values sent,
 * empty ones left out, and, for a field offering Other (`otherValue`, its
 * tick's value), its tick and its box's words (`text`) as one answer.
 */
export function postedPicks(
  sent: readonly string[],
  text: string | undefined,
  otherValue: string | undefined
): readonly string[] {
  const values = sent.filter(value => value !== "");
  return otherValue === undefined
    ? values
    : foldOther(values, text, otherValue);
}

/**
 * The functions above that read nothing outside themselves and one another,
 * carried as written into the plugin's page script (`condition-script`), so
 * a page reads a choice's answer exactly as the server does.
 */
export const OTHER_CHOICE_RULES: readonly ((...args: never[]) => unknown)[] = [
  foldOther,
  postedPicks,
];

/**
 * Why a field's answer is refused where it offers Other, or `undefined` for
 * one it keeps: a choice's value, or typed words within the limit. The Other
 * tick itself is never an answer.
 */
export function otherAnswerRefusal(
  answer: string,
  values: readonly string[]
): string | undefined {
  if (values.includes(answer)) return undefined;
  const typed = answer.trim();
  if (answer === OTHER_VALUE || typed === "") return OTHER_REFUSAL;
  if (typed.length > OTHER_ANSWER_LIMIT) return OTHER_TOO_LONG;
  return undefined;
}
