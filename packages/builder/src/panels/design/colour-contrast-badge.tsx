/**
 * A new colour's contrast as one badge, for the Add color form: the pair it
 * checked ("Text on Page background") and what that pair is good for in light
 * and in dark ("AA ✓" where it is readable as text), with the whole contrast
 * table a hover, a keyboard focus or a click away.
 *
 * The pair named is the better of the colour's two uses, drawn as text on the
 * site's Background or under the site's Text, since a colour is good where any
 * one use of it reads well (dark blue as text, pale yellow as a fill under
 * text). A colour with only a light value is judged by light mode, as its dark
 * value is set later in its own editor; what its light value is good for in
 * dark mode is still said beside it.
 *
 * The figures are the contrast table's own (`contrastTable`), and the table
 * opened is the one a colour's editor draws, so the two say one pair one way.
 *
 * @module colour-contrast-badge
 */
import { Popover, PopoverTrigger } from "@nextlyhq/ui";
import { Moon, Sun, X } from "lucide-react";
import * as React from "react";

import { isElement } from "../../canvas/dom-kind";
import { CONTRAST_BADGE_WORDS as WORDS } from "../../glossary/editor-words";
import { BuilderPopoverContent } from "../../popups/builder-popover";

import {
  ColourContrastTable,
  type ContrastPartners,
} from "./colour-contrast-table";
import {
  contrastTable,
  type ContrastBand,
  type ContrastLine,
  type ContrastRow,
  type ModeColours,
} from "./variable-contrast";

/** The bands from weakest to strongest, so two can be compared. */
const BAND_ORDER: readonly ContrastBand[] = [
  "Low contrast",
  "Large text only",
  "Readable as text",
];

/** A band in the badge: the short word shown, and the rest said aloud. */
const BAND_WORDS: Readonly<
  Record<ContrastBand, { readonly shown: string; readonly said: string }>
> = {
  "Readable as text": { shown: WORDS.pass, said: "" },
  "Large text only": { shown: WORDS.large, said: WORDS.largeRest },
  "Low contrast": { shown: WORDS.low, said: WORDS.lowRest },
};

/** Each use of the colour, named as the pair of colours it is. */
const PAIR_WORDS: Readonly<Record<ContrastRow["name"], string>> = {
  "On background": WORDS.onBackground,
  "With text": WORDS.underText,
};

/** The weaker of two bands. */
function weaker(a: ContrastBand, b: ContrastBand): ContrastBand {
  return BAND_ORDER.indexOf(a) <= BAND_ORDER.indexOf(b) ? a : b;
}

/** The modes a colour is judged in. */
type JudgedMode = keyof ContrastRow["cells"];

/**
 * The modes a colour is judged in: light, and dark only where it has a dark
 * value of its own.
 */
function judgedModes(colour: ModeColours): readonly JudgedMode[] {
  return colour.dark === undefined ? ["light"] : ["light", "dark"];
}

/**
 * What one use of the colour is good for across the modes judged: the
 * weakest one's band; `undefined` where any of them can't be measured.
 */
function bandOfUse(
  row: ContrastRow,
  modes: readonly JudgedMode[]
): ContrastBand | undefined {
  const bands: ContrastBand[] = [];
  for (const mode of modes) {
    const line = row.cells[mode];
    if (line === undefined) return undefined;
    bands.push(line.band);
  }
  return bands.reduce(weaker);
}

/**
 * The use the badge names: the better one across the modes judged, the first
 * where both are as good; `undefined` where neither can be measured.
 */
function bestUse(
  rows: readonly ContrastRow[],
  modes: readonly JudgedMode[]
): ContrastRow | undefined {
  let best: { readonly row: ContrastRow; readonly rank: number } | undefined;
  for (const row of rows) {
    const band = bandOfUse(row, modes);
    if (band === undefined) continue;
    const rank = BAND_ORDER.indexOf(band);
    if (best === undefined || rank > best.rank) best = { row, rank };
  }
  return best?.row;
}

/** One mode of the pair: ☀ or ☾, then its verdict, in words for a reader. */
function ModeMark({
  mode,
  line,
}: {
  mode: JudgedMode;
  line: ContrastLine | undefined;
}): React.JSX.Element {
  const Icon = mode === "light" ? Sun : Moon;
  const words =
    line === undefined
      ? { shown: "–", said: ` ${WORDS.unmeasured}` }
      : BAND_WORDS[line.band];
  return (
    <span className="nx-colour-badge__mode" data-band={line?.band}>
      <Icon aria-hidden="true" size={11} />
      <span className="nx-sr-only">
        {`, ${mode === "light" ? WORDS.light : WORDS.dark}: `}
      </span>
      {words.shown}
      {words.said === "" ? null : (
        <span className="nx-sr-only">{words.said}</span>
      )}
    </span>
  );
}

/** How long the pointer rests on the badge before its table opens. */
const HOVER_MS = 300;

/**
 * The table's open state: opened by a resting pointer, by focus or by a
 * click, and closed only by the author (Escape, its ×, a press elsewhere),
 * never by the pointer or the focus moving on inside the form.
 */
function useTableOpen(): {
  readonly open: boolean;
  readonly setOpen: (open: boolean) => void;
  readonly badge: React.RefObject<HTMLButtonElement | null>;
  readonly opens: Pick<
    React.ComponentPropsWithoutRef<"button">,
    "onPointerEnter" | "onPointerLeave" | "onFocus" | "onClick"
  >;
  readonly giveFocusBack: (event: Event) => void;
} {
  const [open, setOpen] = React.useState(false);
  const badge = React.useRef<HTMLButtonElement | null>(null);
  const resting = React.useRef<number | undefined>(undefined);
  // Set while focus is handed back to the badge, which must not open the
  // table the author has just closed.
  const handingBack = React.useRef(false);
  const stopResting = React.useCallback(() => {
    window.clearTimeout(resting.current);
    resting.current = undefined;
  }, []);
  React.useEffect(() => stopResting, [stopResting]);
  return {
    open,
    setOpen,
    badge,
    opens: {
      onPointerEnter: event => {
        // A finger has no hover: its tap is the click below.
        if (event.pointerType === "touch") return;
        stopResting();
        resting.current = window.setTimeout(() => setOpen(true), HOVER_MS);
      },
      onPointerLeave: stopResting,
      onFocus: () => {
        if (!handingBack.current) setOpen(true);
      },
      // The trigger's own click would close a table the hover opened.
      onClick: event => {
        event.preventDefault();
        stopResting();
        setOpen(true);
      },
    },
    giveFocusBack: event => {
      event.preventDefault();
      const at = badge.current?.ownerDocument.activeElement ?? null;
      // Focus stays in the field the author was in; only focus that was in
      // the table, and so would be lost with it, comes back to the badge.
      const lost =
        at === null ||
        at === at.ownerDocument.body ||
        at.closest(`.${TABLE_CLASS}`) !== null;
      if (!lost) return;
      handingBack.current = true;
      badge.current?.focus();
      handingBack.current = false;
    },
  };
}

/** The opened table's class, by which focus inside it is told apart. */
const TABLE_CLASS = "nx-colour-badge__table";

/** The badge, or nothing where the site has no colour to measure against. */
export function ColourContrastBadge({
  colour,
  partners,
}: {
  colour: ModeColours;
  partners: ContrastPartners;
}): React.JSX.Element | null {
  const { open, setOpen, badge, opens, giveFocusBack } = useTableOpen();
  const rows = contrastTable(colour, partners);
  if (rows.length === 0) return null;
  const use = bestUse(rows, judgedModes(colour));
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        {/* Named by what it shows, after the word that says what it is
            about. */}
        <button
          ref={badge}
          type="button"
          className="nx-colour-badge"
          {...opens}
        >
          <span className="nx-sr-only">{`${WORDS.contrast}: `}</span>
          {use === undefined ? (
            WORDS.unmeasured
          ) : (
            <>
              <span className="nx-colour-badge__pair">
                {PAIR_WORDS[use.name]}
              </span>
              <span className="nx-colour-badge__modes">
                <ModeMark mode="light" line={use.cells.light} />
                <ModeMark mode="dark" line={use.cells.dark} />
              </span>
            </>
          )}
        </button>
      </PopoverTrigger>
      <BuilderPopoverContent
        // Past the form's edge, so the table covers none of its fields.
        side="right"
        align="start"
        sideOffset={20}
        className={TABLE_CLASS}
        aria-label={WORDS.contrast}
        // The author is in the form: the table opens beside it and takes no
        // focus from the field being typed in.
        onOpenAutoFocus={event => event.preventDefault()}
        onCloseAutoFocus={giveFocusBack}
        onFocusOutside={event => {
          // Moving between the form's fields keeps the table; leaving the
          // form closes it.
          const form = badge.current?.closest('[data-slot="popover-content"]');
          if (
            isElement(event.target) &&
            form?.contains(event.target) === true
          ) {
            event.preventDefault();
          }
        }}
      >
        <button
          type="button"
          className="nx-vars__icon-button nx-colour-badge__close"
          aria-label={WORDS.close}
          onClick={() => setOpen(false)}
        >
          <X aria-hidden="true" size={14} />
        </button>
        <ColourContrastTable colour={colour} partners={partners} />
      </BuilderPopoverContent>
    </Popover>
  );
}
