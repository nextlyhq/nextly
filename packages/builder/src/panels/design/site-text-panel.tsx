"use client";

/**
 * Design → Type → "Site text": one row each for Body, the six headings,
 * Links, Buttons and Captions, set once for every page.
 *
 * Each row previews sample text in its current look, in full and in its
 * real font (the site's own faces, loaded for previews by `panel-fonts`),
 * at a size in the same order as the sizes the rows draw at on the page.
 * Beside it, the type size it points at ("H1 · 36 / 1.15"), its typed pair,
 * or, for a row that writes nothing, what the canvas measures for it
 * ("16 / 1.5 · site's own"). A row opens a popup beside the panel, as a
 * variable's row does. A text row is pointed at a type size, which sets its size and line
 * height together, or given a typed size (with the unit menu or "Fluid…")
 * and a line height, or left as "Your site's own", which writes nothing.
 * The Links row has a colour, a colour on hover and when it is underlined.
 *
 * Every edit is a new token set handed to the host, as a variable edit is,
 * so it saves, merges and undoes the same way. What a row writes is said on
 * hover and, while "Show CSS names" is on, under the row.
 *
 * @module site-text-panel
 */
import {
  fluidValue,
  isTokenRef,
  SITE_TEXT_UNDERLINES,
  tokenRef,
  type SiteTextEntry,
  type SiteTextMap,
  type SiteTextRole,
  type SiteTextUnderline,
  type SiteTokenSet,
  type StyleLeaf,
  type TokenMode,
  type NamedClass,
  STYLE_CATALOG,
} from "@nextlyhq/blocks-engine";
import { Button, Popover, PopoverTrigger } from "@nextlyhq/ui";
import * as React from "react";

import {
  useCanvasFrame,
  useCanvasWidth,
} from "../../canvas/canvas-frame-context";
import {
  EDITOR_WORDS,
  FLUID_WORDS,
  TEXT_PREVIEW_WORDS,
} from "../../editor-words";
import { CssHint, CssNamesLine } from "../../inspector/css-hint";
import { HOW_TEXT_WORKS_DOCS_HREF } from "../../shell/docs-links";
import { useStyleGuideAnswer } from "../../style-guide/style-guide-state";
import { previewTextPx, SAMPLE_CURVE } from "../../styles/fluid-size";
import { lineHeightFromText } from "../../styles/style-folded";

import { SectionHeading, type SectionFold } from "./design-group-toggle";
import { commitFocusedField } from "./editor-field-commit";
import type { FluidHook } from "./fluid-popover";
import { usePanelFont } from "./panel-fonts";
import {
  measureSiteText,
  measuredWords,
  pairWords,
  rowFontStack,
  rowOwnFontStack,
  SITE_OWN_WORDS,
  siteTextRowViews,
  siteTextWrites,
  typeSizeChoices,
  withRowTextStyle,
  withSiteTextRow,
  withTypeSize,
  type MeasuredText,
  type SiteTextRowView,
  type TypeSizeChoice,
} from "./site-text-rows";
import { textStyleOptions } from "./text-style-choice";
import { fluidRangeOf, setFluidRange } from "./tokens-studio";
import { VariableChoice } from "./variable-choice";
import { ColourValue } from "./variable-editor";
import { BesidePanelAnchor, BesidePanelContent } from "./variable-popup-parts";
import {
  CloseVariableEditor,
  LineHeightInput,
  SizeModes,
} from "./variable-value-controls";

/** What the section is handed: the set, how to change it, and the mode shown. */
export interface SiteTextSectionProps {
  readonly tokens: SiteTokenSet;
  readonly onChange: (tokens: SiteTokenSet) => void;
  readonly readOnly: boolean;
  readonly mode: TokenMode;
  /** The rows the site's code supplies, which Reset returns a row to. */
  readonly supplied?: SiteTextMap | undefined;
  /**
   * The site's class library, whose text styles a row may follow
   * ("Heading 1 uses Display"). Absent: none is offered.
   */
  readonly classes?: readonly NamedClass[] | undefined;
  /** The section's fold in the panel. Absent: it doesn't fold. */
  readonly fold?: SectionFold | undefined;
}

/** What the section's fold is kept under in the author's folds. */
export const SITE_TEXT_FOLD = "site-text";

/** The words each underline is offered by. */
const UNDERLINE_WORDS: Readonly<Record<SiteTextUnderline, string>> = {
  always: "Always",
  hover: "On hover",
  never: "Never",
};

/** The CSS properties a row writes, for the "Show CSS names" line. */
function cssNamesOf(role: SiteTextRole): string[] {
  return role === "link"
    ? ["color", "text-decoration"]
    : ["font-size", "line-height"];
}

/**
 * The sample a row previews its look with: a sentence for Body, and the
 * row's own name for the rest ("Heading 1"), as short as a heading is.
 */
function sampleOf(row: SiteTextRowView): string {
  return row.role === "body" ? TEXT_PREVIEW_WORDS.bodySample : row.label;
}

/**
 * A row's preview size: the size it writes, a fluid one measured at the
 * canvas's width, else the size the canvas measures for it, put on one
 * curve so every row keeps the order of the sizes it previews.
 */
function previewPx(
  row: SiteTextRowView,
  measured: MeasuredText | undefined,
  width: number
): number {
  // A row following a text style draws the style's size at the canvas's
  // width, which only the canvas can say; its base size is the fallback.
  const fromCanvas =
    row.follows !== undefined && measured !== undefined
      ? `${String(measured.px)}px`
      : undefined;
  const size = fromCanvas ?? row.size;
  const written =
    size === undefined ? undefined : previewTextPx(size, width, SAMPLE_CURVE);
  const fallback = `${String(measured?.px ?? 16)}px`;
  return (
    written ??
    previewTextPx(fallback, width, SAMPLE_CURVE) ??
    SAMPLE_CURVE.floor
  );
}

/**
 * What a row says beside its name: the type size it points at, its pair, a
 * link's look, or for a row that writes nothing, what the canvas measures.
 */
function rowWords(
  row: SiteTextRowView,
  measured: MeasuredText | undefined
): string {
  if (row.pair === SITE_OWN_WORDS) return measuredWords(measured);
  if (row.role !== "link") return row.pair;
  const underline = row.entry?.underline;
  return underline === undefined
    ? "Color"
    : `Underline ${UNDERLINE_WORDS[underline].toLowerCase()}`;
}

/** How many frames to wait for the canvas's page to be drawn. */
const MEASURE_TRIES = 20;

/**
 * What the canvas draws each row's text at, measured again after each edit
 * once the canvas has drawn it, when the canvas's width (its media queries
 * may change the sizes), its light or dark mode or the site's text styles
 * change, and when it loads another document; tried
 * again each frame while the canvas has no page drawn yet.
 */
function useMeasuredSiteText(
  /** What the canvas draws from: a change of any of these re-measures. */
  drawnFrom: {
    tokens: SiteTokenSet;
    width: number;
    mode: TokenMode;
    classes: readonly NamedClass[] | undefined;
  }
): Partial<Record<SiteTextRole, MeasuredText>> | undefined {
  const doc = useCanvasFrame().document;
  const [measured, setMeasured] = React.useState<
    Partial<Record<SiteTextRole, MeasuredText>> | undefined
  >(undefined);
  React.useEffect(() => {
    if (doc === null) return;
    const view = doc.defaultView;
    const later = (run: () => void): number =>
      view?.requestAnimationFrame === undefined
        ? Number(setTimeout(run, 0))
        : view.requestAnimationFrame(run);
    // Two frames: the canvas writes an edit's rules in the frame after it.
    let tries = 0;
    const measure = (): void => {
      const read = measureSiteText(doc);
      tries += 1;
      if (read === undefined && tries < MEASURE_TRIES) {
        pending = later(measure);
        return;
      }
      setMeasured(read);
    };
    let pending = later(() => {
      pending = later(measure);
    });
    return () => {
      if (view?.cancelAnimationFrame === undefined) clearTimeout(pending);
      else view.cancelAnimationFrame(pending);
    };
  }, [
    doc,
    drawnFrom.tokens,
    drawnFrom.width,
    drawnFrom.mode,
    drawnFrom.classes,
  ]);
  return measured;
}

/** The Site text section, for the Type tab. */
export function SiteTextSection({
  tokens,
  onChange,
  readOnly,
  mode,
  supplied,
  classes,
  fold,
}: SiteTextSectionProps): React.JSX.Element {
  const id = React.useId();
  const rows = siteTextRowViews(tokens, mode, classes);
  const measured = useMeasuredSiteText({
    tokens,
    width: useCanvasWidth(),
    mode,
    classes,
  });
  return (
    <section
      className="nx-vars__group nx-site-text"
      aria-labelledby={id}
      // Which group this is, for the panel finding the tab's first group.
      data-group={SITE_TEXT_FOLD}
      data-folded={fold?.folded === true ? "" : undefined}
    >
      <div className="nx-vars__group-head">
        <SectionHeading
          id={id}
          heading={EDITOR_WORDS.siteText}
          count={rows.length}
          fold={fold}
        />
        <HowTextWorks />
      </div>
      {fold?.folded === true ? null : (
        <ul className="nx-vars__list">
          {rows.map(row => (
            <SiteTextRow
              key={row.role}
              row={row}
              tokens={tokens}
              onChange={onChange}
              readOnly={readOnly}
              mode={mode}
              resetTo={supplied?.[row.role]}
              classes={classes}
              measured={measured?.[row.role]}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

/**
 * "How text works", on the section's header: the docs page on how the
 * Text tab's parts fit together, in a new tab so the panel stays as it was.
 * It stands in the summary's place while the section is folded.
 */
function HowTextWorks(): React.JSX.Element {
  return (
    <a
      className="nx-vars__link nx-site-text__help"
      href={HOW_TEXT_WORKS_DOCS_HREF}
      target="_blank"
      rel="noreferrer"
    >
      How text works
    </a>
  );
}

/** One row: its button, what it writes, and its popup. */
function SiteTextRow({
  row,
  tokens,
  onChange,
  readOnly,
  mode,
  resetTo,
  classes,
  measured,
}: {
  row: SiteTextRowView;
  tokens: SiteTokenSet;
  onChange: (tokens: SiteTokenSet) => void;
  readOnly: boolean;
  mode: TokenMode;
  resetTo: SiteTextEntry | undefined;
  classes: readonly NamedClass[] | undefined;
  /** What the canvas draws the row's text at, once measured. */
  measured: MeasuredText | undefined;
}): React.JSX.Element {
  const [open, setOpen] = React.useState(false);
  // The style guide's click on this row opens its popup, as the row's own does.
  useStyleGuideAnswer(
    item => item.kind === "site-text" && item.role === row.role,
    () => setOpen(true)
  );
  const line = React.useRef<HTMLDivElement>(null);
  const namesId = React.useId();
  const words = rowWords(row, measured);
  return (
    <PopupRow open={open} onOpen={setOpen}>
      {/* Its editor opens beside the row, just outside the panel. */}
      <BesidePanelAnchor row={line} />
      <div className="nx-vars__line" ref={line}>
        <CssHint writes={siteTextWrites(tokens, row.role, row.entry, classes)}>
          <PopoverTrigger asChild>
            <button
              type="button"
              className="nx-vars__row nx-site-text__row"
              data-site-text={row.role}
              data-open={open ? "" : undefined}
            >
              <span
                className="nx-vars__name"
                title={row.label}
                aria-hidden="true"
              >
                {row.label}
              </span>
              <RowSample
                row={row}
                tokens={tokens}
                mode={mode}
                measured={measured}
                classes={classes}
              />
              <span
                className="nx-vars__chip"
                title={chipTip(row, measured, words)}
                aria-hidden="true"
              >
                {words}
              </span>
              {/* The row's name, in one element, named with its section so
                  "Body" here is never taken for a type size of the same name
                  in the list below. Text rather than an aria-label, which
                  would have to hold every drawn word, the sample included. */}
              <span className="nx-sr-only">
                {row.follows === undefined
                  ? `${EDITOR_WORDS.siteText}: ${row.label}, ${words}`
                  : `${EDITOR_WORDS.siteText}: ${row.label} uses ${row.follows.name}`}
              </span>
            </button>
          </PopoverTrigger>
        </CssHint>
      </div>
      <CssNamesLine id={namesId} names={cssNamesOf(row.role)} />
      <BesidePanelContent
        className="nx-vars-editor nx-site-text__editor"
        aria-label={`${readOnly ? "" : "Edit "}${row.label}`}
      >
        <CloseVariableEditor.Provider value={() => setOpen(false)}>
          <SiteTextEditor
            row={row}
            tokens={tokens}
            onChange={onChange}
            readOnly={readOnly}
            mode={mode}
            resetTo={resetTo}
            classes={classes}
          />
        </CloseVariableEditor.Provider>
      </BesidePanelContent>
    </PopupRow>
  );
}

/**
 * A row's chip's tooltip: for a row that writes nothing, once measured,
 * where its numbers come from; else its words whole.
 */
function chipTip(
  row: SiteTextRowView,
  measured: MeasuredText | undefined,
  words: string
): string {
  return row.pair === SITE_OWN_WORDS && measured !== undefined
    ? TEXT_PREVIEW_WORDS.measuredTip
    : words;
}

/**
 * A row's sample, in its real font and at a size in the order of the sizes
 * the rows draw at.
 */
function RowSample({
  row,
  tokens,
  mode,
  measured,
  classes,
}: {
  row: SiteTextRowView;
  tokens: SiteTokenSet;
  mode: TokenMode;
  measured: MeasuredText | undefined;
  classes: readonly NamedClass[] | undefined;
}): React.JSX.Element {
  const width = useCanvasWidth();
  // The font the canvas measures, once it is measured: what the page draws,
  // a text style's font at the canvas's width included. Before that, the
  // font the row writes, else what the site writes for it.
  const family = usePanelFont(
    measured?.family ??
      rowOwnFontStack(tokens, row.role, mode, classes) ??
      rowFontStack(tokens, row.role, mode, classes)
  );
  const heading = /^h[1-6]$/.test(row.role);
  return (
    <span
      className="nx-site-text__preview"
      aria-hidden="true"
      style={{
        fontSize: `${String(previewPx(row, measured, width))}px`,
        fontWeight: measured?.weight ?? (heading ? 700 : 400),
        ...(family === undefined ? {} : { fontFamily: family }),
      }}
    >
      {sampleOf(row)}
    </span>
  );
}

/**
 * A Design row with a popup beside the panel: the row's line and its popup
 * inside, and what follows the row (a refusal) after it. A field still being
 * typed in commits before the popup closes. Shared by Site text's rows and
 * the text styles'.
 */
export function PopupRow({
  open,
  onOpen,
  after,
  children,
}: {
  open: boolean;
  onOpen: (open: boolean) => void;
  after?: React.ReactNode;
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <li className="nx-vars__item" data-open={open ? "" : undefined}>
      <Popover
        open={open}
        onOpenChange={next => {
          if (!next) commitFocusedField(globalThis.document);
          onOpen(next);
        }}
        modal
      >
        {children}
      </Popover>
      {after}
    </li>
  );
}

/** A row's popup: a link's colours and underline, or a text row's size. */
function SiteTextEditor(props: {
  row: SiteTextRowView;
  tokens: SiteTokenSet;
  onChange: (tokens: SiteTokenSet) => void;
  readOnly: boolean;
  mode: TokenMode;
  /** The row the site's code supplies, or none: the built-in one. */
  resetTo: SiteTextEntry | undefined;
  /** The site's classes, whose text styles a text row may follow. */
  classes: readonly NamedClass[] | undefined;
}): React.JSX.Element {
  const { row, tokens, onChange, readOnly, resetTo } = props;
  return (
    <div className="nx-vars-editor__body" spellCheck={false}>
      <p className="nx-vars-editor__label nx-site-text__title">{row.label}</p>
      {row.role === "link" ? (
        <LinkFields {...props} />
      ) : (
        <SizeFields {...props} />
      )}
      {readOnly || !row.stated ? null : (
        <div className="nx-vars-editor__actions">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="nx-vars-editor__button"
            // Back to the code's row where it supplies one, else the built-in.
            onClick={() => onChange(withSiteTextRow(tokens, row.role, resetTo))}
          >
            Reset
          </Button>
        </div>
      )}
    </div>
  );
}

/**
 * Which way a text row is set: a type size's identity, "custom" for a typed
 * size, or "own" for the site's own.
 */
type SizeWay = string;

/** The way a text style is chosen by, beside a type size's identity. */
const TEXT_STYLE_WAY = "text:";

/** The way a row's values say it is set. */
function wayOf(row: SiteTextRowView): SizeWay {
  if (row.follows !== undefined) return `${TEXT_STYLE_WAY}${row.follows.id}`;
  const size = row.entry?.fontSize;
  if (isTokenRef(size)) return size.$token;
  return size === undefined && row.entry?.lineHeight === undefined
    ? "own"
    : "custom";
}

/** A text row's size: a type size, "Custom size", or "Your site's own". */
function SizeFields({
  row,
  tokens,
  onChange,
  readOnly,
  mode,
  classes,
}: {
  row: SiteTextRowView;
  tokens: SiteTokenSet;
  onChange: (tokens: SiteTokenSet) => void;
  readOnly: boolean;
  mode: TokenMode;
  classes: readonly NamedClass[] | undefined;
}): React.JSX.Element {
  const name = React.useId();
  const choices = typeSizeChoices(tokens, mode);
  // The text styles the row may follow in place of a size of its own, in
  // the order Design lists them: the one rule every text style picker reads.
  const followable = textStyleOptions(classes, tokens, mode);
  const stored = wayOf(row);
  // "Custom size" chosen shows its fields before anything is typed.
  const [typing, setTyping] = React.useState(false);
  const way = typing && stored !== "custom" ? "custom" : stored;
  const pick = (next: SizeWay): void => {
    setTyping(next === "custom");
    if (next === "custom") return;
    if (next.startsWith(TEXT_STYLE_WAY)) {
      onChange(
        withRowTextStyle(tokens, row.role, next.slice(TEXT_STYLE_WAY.length))
      );
      return;
    }
    onChange(
      next === "own"
        ? withSiteTextRow(tokens, row.role, {})
        : withTypeSize(tokens, row.role, next)
    );
  };
  const options: readonly { value: SizeWay; label: string }[] = [
    { value: "own", label: SITE_OWN_WORDS },
    ...choices.map(choice => ({
      value: choice.size,
      label: `${choice.name} · ${choice.pair}`,
    })),
    { value: "custom", label: "Custom size" },
    ...followable.map(style => ({
      value: `${TEXT_STYLE_WAY}${style.id}`,
      label: `Text style: ${style.name}`,
    })),
  ];
  return (
    <>
      <fieldset className="nx-site-text__sizes">
        <legend className="nx-vars-editor__label">Type size</legend>
        {options.map(option => (
          <label key={option.value} className="nx-site-text__option">
            <input
              type="radio"
              name={name}
              value={option.value}
              checked={way === option.value}
              disabled={readOnly}
              onChange={() => pick(option.value)}
            />
            <span>{option.label}</span>
          </label>
        ))}
      </fieldset>
      {way === "custom" ? (
        <TypedSize
          row={row}
          tokens={tokens}
          onChange={onChange}
          readOnly={readOnly}
          choices={choices}
        />
      ) : null}
    </>
  );
}

/** A plain value as a field shows it. */
function plain(value: unknown): string {
  return typeof value === "string" || typeof value === "number"
    ? String(value)
    : "";
}

/** A typed size, with its unit menu and "Fluid…", and a typed line height. */
function TypedSize({
  row,
  tokens,
  onChange,
  readOnly,
}: {
  row: SiteTextRowView;
  tokens: SiteTokenSet;
  onChange: (tokens: SiteTokenSet) => void;
  readOnly: boolean;
  choices: readonly TypeSizeChoice[];
}): React.JSX.Element {
  // Typing a size of its own takes the row off a text style it followed.
  const { textStyle: _followed, ...own } = row.entry ?? {};
  const entry: SiteTextEntry = isTokenRef(own.fontSize) ? {} : own;
  const write = (next: SiteTextEntry): void =>
    onChange(withSiteTextRow(tokens, row.role, next));
  const range = fluidRangeOf(tokens);
  const size = plain(entry.fontSize);
  const fluid: FluidHook = {
    sizes: entry.fluid,
    value: size,
    range,
    onFluid: sizes =>
      write({ ...entry, fontSize: fluidValue(sizes, range), fluid: sizes }),
    onRange: next => onChange(setFluidRange(tokens, next)),
  };
  return (
    <div className="nx-site-text__typed">
      {/* Fixed or Fluid, as every size editor reads: a fluid size is its
          two sizes and the sentence they make, never its code. */}
      <SizeModes
        heading={FLUID_WORDS.size}
        label="Size"
        value={size}
        readOnly={readOnly}
        onCommit={value => {
          const { fluid: _made, ...rest } = entry;
          write({ ...rest, fontSize: value });
        }}
        css={`
          font-size: ${size};
        `}
        fluid={fluid}
      />
      <LineHeightInput
        label="Line height"
        value={plain(entry.lineHeight)}
        readOnly={readOnly}
        onCommit={value => {
          const typed = lineHeightFromText(value);
          if (typeof typed !== "string" && typeof typed !== "number") return;
          write({ ...entry, lineHeight: typed });
        }}
      />
      <p className="nx-site-text__said">
        {pairWords(size, plain(entry.lineHeight))}
      </p>
    </div>
  );
}

/** The catalog's leaf for a text colour, which offers the colour variables. */
const COLOUR_LEAF: StyleLeaf | undefined = (() => {
  const entry = STYLE_CATALOG.find(each => each.property === "color");
  const shape = entry?.shape;
  return shape !== undefined && "cssProperty" in shape ? shape : undefined;
})();

/** The Links row: its colour, its colour on hover, and its underline. */
function LinkFields({
  row,
  tokens,
  onChange,
  readOnly,
}: {
  row: SiteTextRowView;
  tokens: SiteTokenSet;
  onChange: (tokens: SiteTokenSet) => void;
  readOnly: boolean;
  mode: TokenMode;
}): React.JSX.Element {
  const name = React.useId();
  const entry = row.entry ?? {};
  const write = (next: SiteTextEntry): void =>
    onChange(withSiteTextRow(tokens, "link", next));
  return (
    <>
      <LinkColour
        label="Color"
        value={entry.color}
        tokens={tokens}
        readOnly={readOnly}
        onValue={color => write({ ...entry, color })}
      />
      <LinkColour
        label="Color on hover"
        value={entry.hoverColor}
        tokens={tokens}
        readOnly={readOnly}
        onValue={hoverColor => write({ ...entry, hoverColor })}
      />
      <fieldset className="nx-site-text__sizes" aria-label="Underline">
        <legend className="nx-vars-editor__label">Underline</legend>
        {SITE_TEXT_UNDERLINES.map(underline => (
          <label key={underline} className="nx-site-text__option">
            <input
              type="radio"
              name={name}
              value={underline}
              checked={entry.underline === underline}
              disabled={readOnly}
              onChange={() => write({ ...entry, underline })}
            />
            <span>{UNDERLINE_WORDS[underline]}</span>
          </label>
        ))}
      </fieldset>
    </>
  );
}

/** One of a link's colours: typed or picked, or a colour variable. */
function LinkColour({
  label,
  value,
  tokens,
  readOnly,
  onValue,
}: {
  label: string;
  value: SiteTextEntry["color"];
  tokens: SiteTokenSet;
  readOnly: boolean;
  onValue: (value: SiteTextEntry["color"]) => void;
}): React.JSX.Element {
  const held = isTokenRef(value) ? value.$token : undefined;
  return (
    <div className="nx-site-text__colour">
      {held === undefined ? (
        <ColourValue
          label={label}
          value={plain(value)}
          readOnly={readOnly}
          onCommit={onValue}
        />
      ) : (
        <p className="nx-vars-editor__field">
          <span className="nx-vars-editor__label">{label}</span>
          <span className="nx-vars-editor__mono">{held}</span>
        </p>
      )}
      {readOnly || COLOUR_LEAF === undefined ? null : (
        <VariableChoice
          leaf={COLOUR_LEAF}
          tokens={tokens}
          current={held}
          label={label}
          onPick={identity => onValue(tokenRef(identity))}
        />
      )}
    </div>
  );
}
