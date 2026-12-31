/**
 * The environment a run's target line names, in words and in colour:
 * `● STAGING staging.example.com · as Sara Malik`, with `HELD` after the
 * environment while the site is held.
 *
 * Local is blue, staging amber and production red; `HELD` is red in any
 * environment. The words are the same with colour off (`NO_COLOR`, or a
 * stream that is not a terminal), so a pipe, a log and a person who can't
 * tell the colours apart all read the environment. What isn't known is left
 * out, never guessed: a site that does not report its environment gets no
 * environment word.
 *
 * @module cli/render/environment-mark
 * @experimental
 */
import pc from "picocolors";

import type { SiteEnvironment } from "../../domains/environments/environments";

/**
 * What a run knows of the site it works on: its environment and whether it
 * is held, each null where the run can't know it.
 *
 * @experimental
 */
export interface ShownSiteState {
  readonly environment: SiteEnvironment | null;
  readonly held: boolean | null;
}

type Colors = ReturnType<typeof pc.createColors>;

/** Each environment's colour on the command line. */
const PAINT: Readonly<
  Record<SiteEnvironment, (colors: Colors) => (text: string) => string>
> = {
  local: colors => colors.blue,
  staging: colors => colors.yellow,
  production: colors => colors.red,
};

/** The paint for `state`'s dot: its environment's colour, red for a held site with none known. */
function dotPaint(
  state: ShownSiteState,
  colors: Colors
): (text: string) => string {
  if (state.environment !== null) return PAINT[state.environment](colors);
  return state.held === true ? colors.red : (text: string) => text;
}

/**
 * The words naming `state`: the environment in capitals, then `HELD` while
 * the site is held, each in its colour when `color` is on; empty where
 * neither is known.
 *
 * @experimental
 */
export function environmentMark(state: ShownSiteState, color: boolean): string {
  const colors = pc.createColors(color);
  const words: string[] = [];
  if (state.environment !== null) {
    words.push(
      colors.bold(
        PAINT[state.environment](colors)(state.environment.toUpperCase())
      )
    );
  }
  if (state.held === true) words.push(colors.bold(colors.red("HELD")));
  return words.join(" ");
}

/**
 * A target line: the dot, the words naming `state`, then `rest` (where the
 * run works and as whom). Where `state` names nothing, `unknown` stands in
 * for the words (`LIVE` for a site that does not report its environment).
 *
 * @experimental
 */
export function targetLine(
  rest: string,
  state: ShownSiteState,
  options: { color: boolean; unknown: string }
): string {
  const mark = environmentMark(state, options.color);
  const dot = dotPaint(state, pc.createColors(options.color))("●");
  return `${dot} ${mark === "" ? options.unknown : mark} ${rest}`;
}
