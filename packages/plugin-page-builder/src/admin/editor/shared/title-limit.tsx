"use client";

/**
 * A page title's limit as every title field shows it (New page, Rename and
 * Page settings): how many characters are left once the title nears the
 * limit, counted as people see them, and the title rule's refusal on the
 * field. The text is never cut: what is typed past the limit stays for the
 * author to correct.
 *
 * While an input method composes a character (Urdu, Chinese, Japanese), the
 * count and the refusal wait for the composition to end, so a half-made
 * character is neither counted nor refused.
 *
 * @module admin/editor/shared/title-limit
 */
import { countCharacters } from "@nextlyhq/blocks-engine";
import { useState, type CompositionEvent, type JSX } from "react";

import {
  PAGE_TITLE_COUNT_FROM,
  PAGE_TITLE_MAX,
  PAGE_TITLE_WORDS,
} from "../../../pages-write-contract";

/** The composition handlers a title input is given. */
export interface CompositionHandlers {
  onCompositionStart: (event: CompositionEvent<HTMLInputElement>) => void;
  onCompositionEnd: () => void;
}

/** What a title field shows of its limit, for the text as it stands. */
export interface TitleLimit {
  /** The characters left under the limit (below 0 past it), or undefined while far from it. */
  readonly left: number | undefined;
  /** The refusal of a title over the limit, or undefined. */
  readonly tooLong: string | undefined;
  /** The text as last settled: what was typed, less a composition under way. */
  readonly settled: string;
  readonly composition: CompositionHandlers;
}

/**
 * `value`'s limit, read from the text as it was when no composition was
 * under way. Counted as the title is stored: callers that trim it pass it
 * trimmed.
 */
export function useTitleLimit(
  value: string,
  measure: (settled: string) => string = settled => settled
): TitleLimit {
  // The text when a composition began, shown until it ends.
  const [held, setHeld] = useState<string | null>(null);
  const settled = held ?? value;
  const count = countCharacters(measure(settled));
  return {
    left: count >= PAGE_TITLE_COUNT_FROM ? PAGE_TITLE_MAX - count : undefined,
    tooLong: count > PAGE_TITLE_MAX ? PAGE_TITLE_WORDS.tooLong : undefined,
    settled,
    composition: {
      onCompositionStart: event => setHeld(event.currentTarget.value),
      onCompositionEnd: () => setHeld(null),
    },
  };
}

/** How many characters are left, in the admin's words for every count it shows. */
export function charactersLeftWords(left: number): string {
  const count = Math.abs(left);
  const noun = count === 1 ? "character" : "characters";
  return left >= 0
    ? `${String(count)} ${noun} left`
    : `${String(count)} ${noun} over the limit`;
}

/** The count under a title field, once it nears the limit; nothing before. */
export function CharactersLeft({
  id,
  left,
}: {
  id: string;
  left: number | undefined;
}): JSX.Element | null {
  if (left === undefined) return null;
  return (
    <p
      id={id}
      className={
        left < 0
          ? "nx-pb-title-limit__left nx-pb-title-limit__left--over"
          : "nx-pb-title-limit__left"
      }
      data-slot="title-characters-left"
    >
      {charactersLeftWords(left)}
    </p>
  );
}

/** Why a title field's title is refused, under the field; nothing while it is not. */
export function TitleProblem({
  id,
  problem,
}: {
  id: string;
  problem: string | undefined;
}): JSX.Element | null {
  if (problem === undefined) return null;
  return (
    <p id={id} role="alert" className="nx-pb-title-limit__problem">
      {problem}
    </p>
  );
}
