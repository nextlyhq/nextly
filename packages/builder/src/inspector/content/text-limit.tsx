"use client";

/**
 * A short text held to the limit its block declares on the prop
 * (`maxLength`), as every field of the Content tab shows it: how many
 * characters are left once the text nears the limit, and, past it, that the
 * text is too long. Counted as people see characters, by the engine's one
 * count, so the field and the page's save agree on every script.
 *
 * The text is never cut: what is typed or pasted past the limit stays for
 * its author to shorten, and the save refuses the page until it is. While an
 * input method composes a character (Urdu, Chinese, Japanese), the count
 * waits for the composition to end, so a half-made character is neither
 * counted nor refused.
 *
 * A button's words (a prop declared `actionLabel`) also carry advice, never
 * a refusal, once they would wrap on the narrowest screen.
 *
 * @module text-limit
 */
import {
  charactersOf,
  countCharacters,
  LIMIT_WARNING_RATIO,
  type PropSchema,
} from "@nextlyhq/blocks-engine";
import * as React from "react";

import { NARROWEST_PREVIEW_WIDTH } from "../../canvas/canvas-width";
import { TEXT_LIMIT_WORDS } from "../../glossary/editor-words";

/**
 * The limit a prop declares on its text, or `undefined` for none. Only a
 * whole number of at least one is a limit: anything else declares nothing,
 * as the page's save reads it.
 */
export function declaredTextLimit(
  schema: PropSchema | undefined
): number | undefined {
  const max = schema?.maxLength;
  return typeof max === "number" && Number.isInteger(max) && max >= 1
    ? max
    : undefined;
}

/** The composition handlers a limited field is given. */
interface CompositionHandlers {
  onCompositionStart: (
    event: React.CompositionEvent<HTMLInputElement | HTMLTextAreaElement>
  ) => void;
  onCompositionEnd: () => void;
}

/** What a limited field shows of its limit, for the text as it stands. */
export interface TextLimit {
  /** The characters left (below 0 past the limit), or undefined while far from it. */
  readonly left: number | undefined;
  /** Whether the text is over the limit. */
  readonly over: boolean;
  /** The text as last settled: what was typed, less a composition under way. */
  readonly settled: string;
  readonly composition: CompositionHandlers;
}

/**
 * `value`'s standing against `max`, read from the text as it was when no
 * composition was under way. Nothing to show where `max` is undefined.
 */
export function useTextLimit(
  value: string,
  max: number | undefined
): TextLimit {
  // The text when a composition began, counted until it ends.
  const [held, setHeld] = React.useState<string | null>(null);
  const settled = held ?? value;
  // Counted only where a limit is declared, and only past the length that
  // could reach the count: a text of fewer UTF-16 units than the count
  // starts at holds fewer characters still.
  const from =
    max === undefined ? undefined : Math.ceil(max * LIMIT_WARNING_RATIO);
  const count =
    from === undefined || settled.length < from ? 0 : countCharacters(settled);
  return {
    left:
      max !== undefined && from !== undefined && count >= from
        ? max - count
        : undefined,
    over: max !== undefined && count > max,
    settled,
    composition: {
      onCompositionStart: event => setHeld(event.currentTarget.value),
      onCompositionEnd: () => setHeld(null),
    },
  };
}

/** The ids a limited field is described by: its count and its problem. */
export function textLimitIds(id: string, limit: TextLimit): string[] {
  return [
    ...(limit.left === undefined ? [] : [`${id}-count`]),
    ...(limit.over ? [`${id}-too-long`] : []),
  ];
}

/**
 * Under a limited field: the count once it nears the limit, and why it is
 * refused once past it. Nothing while it is far from the limit.
 */
export function TextLimitNotes({
  id,
  label,
  max,
  limit,
}: {
  id: string;
  /** The field's name, as the refusal says it. */
  label: string;
  max: number | undefined;
  limit: TextLimit;
}): React.JSX.Element | null {
  if (max === undefined || limit.left === undefined) return null;
  return (
    <>
      <p
        id={`${id}-count`}
        className="nx-inspector__text-count"
        data-over={limit.over ? "" : undefined}
      >
        {TEXT_LIMIT_WORDS.left(limit.left)}
      </p>
      {limit.over ? (
        <p id={`${id}-too-long`} role="alert" className="nx-inspector__problem">
          {TEXT_LIMIT_WORDS.tooLong(label, max)}
        </p>
      ) : null}
    </>
  );
}

/**
 * The width a button's words have on the narrowest screen the editor
 * previews, in ems of the button's text: the screen, less a section's side
 * padding (`space.gutter`, at least 1rem each side) and the button's own
 * (`button.padding-x`, 1.25rem each side), at the page's 16px text.
 */
const ACTION_LINE_EMS = (NARROWEST_PREVIEW_WIDTH - 2 * 16 - 2 * 20) / 16;

/**
 * How wide a character is drawn, in ems: a wide one (Chinese, Japanese or
 * Korean, a full-width form, an emoji) a whole em, any other the average of
 * a proportional typeface's letters. An estimate, since the panel cannot
 * know the site's typeface, made to err toward advising.
 */
const WIDE_EMS = 1;
const NARROW_EMS = 0.55;

/** East Asian wide and full-width characters, and emoji. */
const WIDE =
  /^(?:\p{Extended_Pictographic}|\p{Regional_Indicator}|[ᄀ-ᅟ⺀-〾ぁ-㏿㐀-䶿一-鿿ꀀ-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦\u{20000}-\u{3FFFD}])/u;

/**
 * Whether a button's words would take more than the one line a button is
 * drawn on, at the narrowest screen the editor previews.
 */
export function actionLabelWraps(text: string): boolean {
  let ems = 0;
  for (const character of charactersOf(text.trim())) {
    ems += WIDE.test(character) ? WIDE_EMS : NARROW_EMS;
    if (ems > ACTION_LINE_EMS) return true;
  }
  return false;
}

/** Whether a prop's text is a button's words that would wrap. */
export function advisesShorterAction(
  schema: PropSchema,
  text: string
): boolean {
  return schema.actionLabel === true && actionLabelWraps(text);
}

/**
 * The advice under a button's words once they would wrap: a suggestion,
 * never a refusal, so the page still saves.
 */
export function ActionLabelAdvice({
  id,
  schema,
  text,
}: {
  id: string;
  schema: PropSchema;
  text: string;
}): React.JSX.Element | null {
  if (!advisesShorterAction(schema, text)) return null;
  return (
    <p id={`${id}-advice`} className="nx-inspector__advice">
      {TEXT_LIMIT_WORDS.shorterAction}
    </p>
  );
}
