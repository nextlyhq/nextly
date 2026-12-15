"use client";

/**
 * "Word style" in the text toolbar: the site's named looks for a few words,
 * made in Design › Text, offered as None and each style by name with what it
 * does to the words ("a bit bigger, Brand color"). Choosing one marks the
 * selected words with it; None takes it off. Nowhere to type a size: a few
 * words are bigger or smaller only by a style the designer made, which grows
 * and shrinks with the text around it.
 *
 * The choices open in place of the buttons, as "Turn into"'s do, and the
 * same list is drawn in a Rich text's full editor, so the two offer one set
 * in one way.
 *
 * @module format-word-style
 */

import {
  cssColor,
  isTokenRef,
  isWordStyleId,
  resolveSiteTokens,
  tokenDisplayLabel,
  tokenIdentity,
  usableWordStyles,
  wordStyleBoldWeight,
  wordStyleClassName,
  wordStyleEm,
  type SiteTokenSet,
  type WordStyle,
} from "@nextlyhq/blocks-engine";
import * as React from "react";

import {
  describeWordStyle,
  WORD_STYLE_WORDS,
} from "../glossary/word-style-words";

import { useCanvasInputs } from "./canvas-inputs";

/** One choice of the list: a style by id, or None (`null`). */
export interface WordStyleChoice {
  readonly id: string | null;
  readonly name: string;
  /** What it does to the words, in a few plain words. */
  readonly note: string;
}

/**
 * The choices for a site's word styles: None, then each style the site can
 * draw, in the site's order, each described by what it does, its color named
 * by the site color it points at.
 */
export function wordStyleChoicesOf(
  tokens: SiteTokenSet | undefined
): readonly WordStyleChoice[] {
  const styles = usableWordStyles(tokens?.wordStyles);
  const colors = new Map(
    (styles.length === 0 ? [] : resolveSiteTokens(tokens).tokens).map(token => [
      tokenIdentity(token),
      tokenDisplayLabel(token),
    ])
  );
  return [
    {
      id: null,
      name: WORD_STYLE_WORDS.none,
      note: WORD_STYLE_WORDS.noneNote,
    },
    ...styles.map(style => ({
      id: style.id,
      name: style.name,
      note: describeWordStyle(
        style,
        isTokenRef(style.color) ? colors.get(style.color.$token) : undefined
      ),
    })),
  ];
}

/**
 * The site's variables as the canvas draws with them, its word styles among
 * them; `undefined` where no canvas is drawn or it draws no site sheet.
 */
export function useCanvasTokens(): SiteTokenSet | undefined {
  const site = useCanvasInputs()?.siteStyles;
  return site === undefined || site === false ? undefined : site.tokens;
}

/** The site's word styles as the canvas draws them, as choices. */
export function useWordStyleChoices(): readonly WordStyleChoice[] {
  const tokens = useCanvasTokens();
  return React.useMemo(() => wordStyleChoicesOf(tokens), [tokens]);
}

/**
 * How the editor draws a word style's words while they are edited: the
 * class the page draws them with, for an id the format can draw. Handed to
 * the shared editor, which knows no style of its own.
 */
export const WORD_STYLE_DRAWING = {
  classOf: (id: string): string | undefined =>
    isWordStyleId(id) ? wordStyleClassName(id) : undefined,
} as const;

/**
 * The rules that draw a site's word styles inside `scope`, for a surface
 * away from the canvas, whose sheet is not there (a Rich text's full editor):
 * each style's size relative to the text around it, its weight, and its
 * color with a site color read as the color's own value in the admin's
 * light and dark themes, since the site's variables are not declared there
 * either. A color the format would not write into a style is left out.
 */
export function wordStylePreviewCss(
  tokens: SiteTokenSet | undefined,
  scope: string
): string {
  const styles = usableWordStyles(tokens?.wordStyles);
  if (styles.length === 0) return "";
  const values = new Map(
    resolveSiteTokens(tokens).tokens.map(token => [
      tokenIdentity(token),
      token.values,
    ])
  );
  return styles.flatMap(style => previewRules(style, values, scope)).join("\n");
}

/** A site color's values, light and dark, by identity. */
type ColorValues = ReadonlyMap<string, { light: string; dark?: string }>;

/**
 * One style's rules for the preview: its look, its color in the admin's dark
 * theme where the site color has a dark value of its own (the page the words
 * are on follows that theme), and the weight bold words wearing it keep.
 */
function previewRules(
  style: WordStyle,
  values: ColorValues,
  scope: string
): string[] {
  const own = isTokenRef(style.color) ? undefined : cssColor(style.color);
  const site = isTokenRef(style.color)
    ? values.get(style.color.$token)
    : undefined;
  const light = own ?? cssColor(site?.light);
  const dark = cssColor(site?.dark);
  const name = wordStyleClassName(style.id);
  const declarations = [
    `font-size:${wordStyleEm(style.size)}`,
    ...(light === undefined ? [] : [`color:${light}`]),
    ...(style.weight === undefined ? [] : [`font-weight:${style.weight}`]),
  ];
  return [
    `${scope} .${name}{${declarations.join(";")}}`,
    ...(dark === undefined || dark === light
      ? []
      : [`.dark ${scope} .${name}{color:${dark}}`]),
    ...(style.weight === undefined
      ? []
      : [
          `${scope} :is(strong,b).${name}{font-weight:${String(wordStyleBoldWeight(style.weight))}}`,
        ]),
  ];
}

/** Arrow keys, Home and End move between the choices, wrapping. */
function moveAmongChoices(event: React.KeyboardEvent<HTMLElement>): void {
  const items = [
    ...event.currentTarget.querySelectorAll<HTMLElement>(
      "[role='menuitemradio']"
    ),
  ];
  if (items.length === 0) return;
  const at = items.indexOf(
    event.currentTarget.ownerDocument.activeElement as HTMLElement
  );
  const to: Record<string, number> = {
    ArrowDown: at + 1,
    ArrowUp: at - 1,
    Home: 0,
    End: items.length - 1,
  };
  const next = to[event.key];
  if (next === undefined) return;
  event.preventDefault();
  event.stopPropagation();
  items[(next + items.length) % items.length]?.focus();
}

/**
 * The choices, open: None and each style, the selected words' own said
 * checked. Choosing one hands it to `onChoose`; Escape calls `onClose`. The
 * focus starts on the checked choice, or on None.
 */
export function WordStyleChoices({
  choices,
  current,
  onChoose,
  onClose,
  classPrefix,
}: {
  choices: readonly WordStyleChoice[];
  /**
   * The styles the selected words wear (`null` for none); one is said
   * checked only where they all wear it.
   */
  current: readonly (string | null)[] | undefined;
  onChoose: (id: string | null) => void;
  onClose: () => void;
  /** The class prefix of the surface drawing the list. */
  classPrefix: string;
}): React.JSX.Element {
  const list = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    const checked = list.current?.querySelector<HTMLElement>(
      "[aria-checked='true']"
    );
    const first = list.current?.querySelector<HTMLElement>(
      "[role='menuitemradio']"
    );
    (checked ?? first ?? list.current)?.focus();
  }, []);
  const onlyNone = choices.length === 1;
  const worn = current ?? [null];
  const checked = worn.length === 1 ? worn[0] : undefined;
  return (
    <div
      ref={list}
      role="menu"
      aria-label={WORD_STYLE_WORDS.wordStyle}
      tabIndex={-1}
      // The surface's own choice list, each choice's note set on its line.
      className={`${classPrefix}__choices nx-word-style-choices`}
      onKeyDown={event => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          onClose();
          return;
        }
        moveAmongChoices(event);
      }}
    >
      {choices.map(choice => (
        <button
          key={choice.id ?? ""}
          type="button"
          role="menuitemradio"
          aria-checked={checked === choice.id}
          className={`${classPrefix}__choice`}
          data-word-style={choice.id ?? "none"}
          // The focus stays where it is on a press, so the words' selection
          // is still there for the choice to act on.
          onMouseDown={event => event.preventDefault()}
          onClick={() => onChoose(choice.id)}
        >
          <span>{choice.name}</span>
          <span className={`${classPrefix}__choice-note`}>{choice.note}</span>
        </button>
      ))}
      {onlyNone ? (
        <p className={`${classPrefix}__choice-note`} role="note">
          {WORD_STYLE_WORDS.noneYet}
        </p>
      ) : null}
    </div>
  );
}
