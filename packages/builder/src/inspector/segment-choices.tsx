/**
 * A few choices side by side, one of them chosen: a radio group with one tab
 * stop whose arrow keys choose, as every radio group in the inspector steps.
 * With none chosen (a value no choice writes), the first takes the tab stop.
 *
 * The choices share the row's whole field column, each as wide as the next,
 * so the row never ends in an empty gap that reads as a missing option.
 *
 * Drawn as words, or as icons where the caller gives one for each choice.
 * An icon is named by its choice's words: they are its accessible name and
 * the first line of its tooltip, which opens on hover and on keyboard focus,
 * above what the choice does and what it writes.
 *
 * @module segment-choices
 */
import type { LucideIcon } from "lucide-react";
import * as React from "react";

import { radioGroupStep } from "../shared/roving-radios";

import { CssHint } from "./css-hint";

/**
 * The next choice an arrow key moves to, as every radio group here steps,
 * wrapping at either end and passing over the choices that are held.
 */
function steppedTo(
  key: string,
  from: number,
  allowed: readonly boolean[]
): number | undefined {
  const step = radioGroupStep(key);
  if (step === null) return undefined;
  for (let offset = 1; offset <= allowed.length; offset += 1) {
    const index =
      (from + step * offset + allowed.length * offset) % allowed.length;
    if (allowed[index] === true) return index;
  }
  return undefined;
}

/** Move to the stepped choice: choose it, and take focus to it. */
export function arrowTo(
  event: React.KeyboardEvent<HTMLElement>,
  from: number,
  allowed: readonly boolean[],
  choose: (index: number) => void
): void {
  const next = steppedTo(event.key, from, allowed);
  if (next === undefined) return;
  event.preventDefault();
  choose(next);
  const options =
    event.currentTarget.parentElement?.querySelectorAll<HTMLElement>(
      '[role="radio"]'
    );
  options?.[next]?.focus();
}

/**
 * How the choices are drawn: in their words, or as icons named by them, so
 * an icon always has words for its tooltip and its accessible name.
 */
type ChoiceFaces<T extends string> =
  | {
      labels: Readonly<Record<T, React.ReactNode>>;
      icons?: undefined;
    }
  | {
      labels: Readonly<Record<T, string>>;
      /** The icon each choice is drawn as, in place of its words. */
      icons: Readonly<Record<T, LucideIcon>>;
    };

/** A choice's icon and the words it is named by, where it is drawn as one. */
function iconOf<T extends string>(
  faces: ChoiceFaces<T>,
  option: T
): { name: string; Icon: LucideIcon } | undefined {
  if (faces.icons === undefined) return undefined;
  // Words wherever icons are given: the type holds them to strings there.
  const name = faces.labels[option];
  return typeof name === "string"
    ? { name, Icon: faces.icons[option] }
    : undefined;
}

/**
 * A choice's tooltip lines: an icon's name first, what the choice does under
 * it; a choice in words, only what it does.
 */
function hintOf(
  name: string | undefined,
  summary: string | undefined
): { summary: string | undefined; details: string[] | undefined } {
  if (name === undefined) return { summary, details: undefined };
  return {
    summary: name,
    details: summary === undefined ? undefined : [summary],
  };
}

export function SegmentChoices<T extends string>(
  props: {
    options: readonly T[];
    /** The chosen one, or none while what is stored is no choice's value. */
    on: T | undefined;
    labelId: string;
    onChoose: (on: T) => void;
    /** What each choice writes, for its tooltip, where the caller knows. */
    writes?: Readonly<Record<T, string>> | undefined;
    /**
     * What each choice does, in words, said in its tooltip above the code: a
     * choice's explanation lives there, and under the row only right after
     * the author makes it.
     */
    summaries?: Readonly<Partial<Record<T, string>>> | undefined;
  } & ChoiceFaces<T>
): React.JSX.Element {
  const { options, on, labelId, onChoose, writes, summaries } = props;
  const allowed = options.map(() => true);
  const stop = on === undefined ? options[0] : on;
  return (
    <div role="radiogroup" aria-labelledby={labelId} className="nx-segment">
      {options.map((option, index) => {
        const named = iconOf(props, option);
        const hint = hintOf(named?.name, summaries?.[option]);
        return (
          <CssHint
            key={option}
            writes={writes?.[option]}
            summary={hint.summary}
            details={hint.details}
          >
            <button
              type="button"
              role="radio"
              aria-checked={on === option}
              {...(named === undefined ? {} : { "aria-label": named.name })}
              tabIndex={stop === option ? 0 : -1}
              className="nx-segment__option"
              onKeyDown={event =>
                arrowTo(event, index, allowed, next => {
                  const target = options[next];
                  if (target !== undefined) onChoose(target);
                })
              }
              onClick={() => onChoose(option)}
            >
              {named === undefined ? (
                props.labels[option]
              ) : (
                <named.Icon size={16} aria-hidden="true" />
              )}
            </button>
          </CssHint>
        );
      })}
    </div>
  );
}
