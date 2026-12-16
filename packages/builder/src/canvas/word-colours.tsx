"use client";

/**
 * The colours selected words can be given: the site's own, by name, in the
 * site's order and groups, with the way back to none first.
 *
 * One list for the block toolbar over the canvas and for the full editor a
 * Rich text opens, so a colour is called and ordered the same in both, and as
 * a block's own colour picker calls and orders it: it draws that picker's
 * rows from that picker's parts. Choosing one stores a reference to the site's
 * colour, never the colour itself, so the words follow it when it changes.
 *
 * Where the site allows it, that picker's "Custom color…" is offered too,
 * which stores the colour chosen as it is. Words that already have such a
 * colour keep it, and are drawn in it, whether the site allows more or not.
 *
 * @module word-colours
 */

import {
  drawSiteColours,
  resolveSiteTokens,
  resolveTokenPrefix,
  siteColourId,
  siteColourReference,
  siteColoursOnly,
  storeSiteColours,
  tokenCustomProperty,
  wordColoursOnly,
  type SiteTokenSet,
  type TokenMode,
} from "@nextlyhq/blocks-engine";
import { sharedStyleInputs } from "@nextlyhq/blocks-react";
import { Button } from "@nextlyhq/ui";
import * as React from "react";

import { COLOUR_PICKER_WORDS } from "../glossary/editor-words";
import { CustomColour } from "../inspector/style-inspector/colour-picker-choices";
import { HiddenColours } from "../panels/design/built-in-colours";
import { colourGroups } from "../panels/design/colour-groups";
import { ColourPair, swatchStyle } from "../panels/design/variable-swatch";
import {
  ChoiceList,
  type ChoiceGroup,
  type ListedChoice,
} from "../shared/choice-list";
import {
  colourHexOf,
  shownVariables,
  siteVariables,
  variableLabel,
  type SiteVariable,
} from "../styles/style-colour";

import { useAdminThemeAt } from "./admin-theme";
import { useCanvasInputs, type CanvasInputs } from "./canvas-inputs";
import { FORMAT_BAR_WORDS, WORD_COLOUR_BUTTONS } from "./format-actions";
import {
  formatBar,
  type FormatStyleValue,
  type FormatInlineStyles,
  type WordColourAction,
} from "./format-bar-state";

/** The site's sheet as the canvas draws with it, where the host serves one. */
function siteSheetOf(inputs: CanvasInputs | undefined) {
  const styles = inputs?.siteStyles;
  return typeof styles === "object" ? styles : undefined;
}

/**
 * Whether there are site colours to give words here, so a button that offers
 * them is drawn only where pressing it does something. A host that serves no
 * site styles has none: nothing would define the colour on the page.
 */
export function useOffersWordColours(): boolean {
  return siteSheetOf(useCanvasInputs()) !== undefined;
}

/** The site's colours, every one of them, as they are in `mode`. */
function useSiteColours(mode: TokenMode): {
  readonly tokens: SiteTokenSet | undefined;
  readonly colours: readonly SiteVariable[];
} {
  const tokens = siteSheetOf(useCanvasInputs())?.tokens;
  return React.useMemo(
    () => ({
      tokens,
      colours: siteVariables(tokens, mode).filter(
        variable => variable.kind === "color"
      ),
    }),
    [tokens, mode]
  );
}

/** The row that takes the colour off; a key no site colour can have. */
const NONE_KEY = "\u0000none";
/** The group that row is in, drawn first and with no heading. */
const LEADING_GROUP = "\u0000leading";

/** One row: the way back to none, or one of the site's colours. */
type ColourRow = ListedChoice & { readonly variable?: SiteVariable };

/** The row the selected words already are; none where they differ. */
function heldKeyOf(held: FormatStyleValue | undefined): string | undefined {
  if (held === null) return NONE_KEY;
  // "mixed" is no site colour's reference, so it marks no row, as a fixed
  // colour the words were given elsewhere does not.
  return siteColourId(held);
}

/** The rows and their groups: the way back first, then the site's colours. */
function listingOf(
  none: string,
  colours: readonly SiteVariable[],
  tokens: SiteTokenSet | undefined
): { readonly rows: ColourRow[]; readonly groups: ChoiceGroup[] } {
  const grouped = colourGroups(
    tokens === undefined ? undefined : resolveSiteTokens(tokens)
  );
  const groupOf = new Map(
    grouped.flatMap(group =>
      group.identities.map(identity => [identity, group.name] as const)
    )
  );
  return {
    rows: [
      { key: NONE_KEY, label: none, group: LEADING_GROUP },
      ...colours.map(variable => ({
        key: variable.identity,
        label: variableLabel(variable, colours),
        // Every colour is in one of the groups; a colour in none would not be
        // drawn at all, so it goes with the rows before them.
        group: groupOf.get(variable.identity) ?? LEADING_GROUP,
        variable,
      })),
    ],
    groups: [
      { group: LEADING_GROUP, heading: "" },
      ...grouped.map(group => ({
        group: group.name,
        heading: group.name,
        // As its author typed it, as the block's colour picker draws it.
        typed: true,
      })),
    ],
  };
}

/**
 * One colour's choices, open in place of the buttons or under them.
 *
 * The list takes the focus as it opens and answers the arrow keys, Home, End
 * and Enter; Escape closes it and goes no further, so the dialog or the edit
 * around it stays. `onChoose` is handed a reference to one of the site's
 * colours, as a passage stores it, or `null` for none, or with `custom` a
 * colour as it is; the caller closes it.
 */
export function WordColourChoices({
  action,
  custom = false,
  held,
  mode,
  className,
  onChoose,
  onClose,
}: {
  readonly action: WordColourAction;
  /** Whether a colour that is not the site's may be chosen too. */
  readonly custom?: boolean;
  /** What the selected words hold now, marked in the list. */
  readonly held: FormatStyleValue | undefined;
  /** Light or dark, as the words are drawn, which the swatches show. */
  readonly mode: TokenMode;
  readonly className: string;
  readonly onChoose: (value: string | null) => void;
  readonly onClose: () => void;
}): React.JSX.Element {
  const { name, none } = WORD_COLOUR_BUTTONS[action];
  const { tokens, colours } = useSiteColours(mode);
  const hidden = React.useContext(HiddenColours);
  const heldKey = heldKeyOf(held);
  const { rows, groups } = React.useMemo(
    () =>
      listingOf(
        none,
        // The colour the words hold stays listed, hidden or not.
        shownVariables(colours, hidden, heldKey ?? null),
        tokens
      ),
    [none, colours, hidden, heldKey, tokens]
  );
  return (
    <div
      role="group"
      aria-label={name}
      // A press between the rows leaves the focus here rather than nowhere,
      // which would read as leaving the words.
      tabIndex={-1}
      className={className}
      onKeyDown={event => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }}
    >
      <div className="nx-style-inspector__variables">
        <ChoiceList<ColourRow>
          choices={rows}
          currentKey={heldKey}
          onPick={row => {
            if (row.variable === undefined) {
              onChoose(null);
              return;
            }
            const reference = siteColourReference(row.variable.identity);
            if (reference !== undefined) onChoose(reference);
          }}
          label={COLOUR_PICKER_WORDS.list}
          searchLabel={COLOUR_PICKER_WORDS.search}
          noMatch={COLOUR_PICKER_WORDS.noMatch}
          groups={groups}
          choiceClassName="nx-style-inspector__variable"
          renderChoice={row => <ColourRowView action={action} row={row} />}
        />
        {rows.length > 1 ? null : (
          // Not yet arrived is not the same as none.
          <p
            className="nx-vars__note nx-style-inspector__no-variables"
            role="status"
          >
            {tokens === undefined
              ? COLOUR_PICKER_WORDS.reading
              : COLOUR_PICKER_WORDS.noColours}
          </p>
        )}
        {custom ? <CustomWordColour held={held} onChoose={onChoose} /> : null}
      </div>
    </div>
  );
}

/** Where the picker starts for words with no colour of their own to show. */
const CUSTOM_FALLBACK = "#000000";

/**
 * A colour that is not the site's, folded as a block's own picker folds it.
 * Given to the words by Apply rather than as the picker moves: the words are
 * behind the picker, and every move would be a step of their history.
 */
function CustomWordColour({
  held,
  onChoose,
}: {
  readonly held: FormatStyleValue | undefined;
  readonly onChoose: (value: string) => void;
}): React.JSX.Element {
  const [open, setOpen] = React.useState(false);
  const [draft, setDraft] = React.useState<string | undefined>(undefined);
  // A site colour is a reference, which no picker shows: those words start
  // from the fallback, as words with no colour do.
  const own =
    typeof held === "string" ? colourHexOf(held, undefined) : undefined;
  const shown = draft ?? own;
  return (
    <>
      <CustomColour
        open={open}
        onToggle={() => setOpen(was => !was)}
        shown={shown}
        unrepresented={false}
        fallback={CUSTOM_FALLBACK}
        onColour={setDraft}
      />
      {open ? (
        <div className="nx-style-inspector__custom-body">
          <Button
            type="button"
            size="sm"
            // The colour the picker shows, moved or not.
            onClick={() => onChoose(shown ?? CUSTOM_FALLBACK)}
          >
            {FORMAT_BAR_WORDS.apply}
          </Button>
        </div>
      ) : null}
    </>
  );
}

/** A row as the block's colour picker draws it: swatch, name, light and dark. */
function ColourRowView({
  action,
  row,
}: {
  readonly action: WordColourAction;
  readonly row: ColourRow;
}): React.JSX.Element {
  // The way back, marked as that picker marks "Not set" for the words' own
  // colour and "None" for nothing behind them.
  const none = action === "colour" ? "unset" : "none";
  return (
    <>
      <span
        className="nx-vars__swatch nx-vars__swatch--main"
        aria-hidden="true"
        data-row={row.variable === undefined ? none : undefined}
        style={swatchStyle(row.variable?.swatch)}
      />
      <span className="nx-style-inspector__variable-name">{row.label}</span>
      {row.variable === undefined ? null : (
        <ColourPair {...row.variable.pair} />
      )}
    </>
  );
}

/** How words hold their colours, on a site that writes its own under `prefix`. */
function formsUnder(prefix: string): FormatInlineStyles {
  return {
    draw: stored => drawSiteColours(stored, prefix),
    store: storeSiteColours,
    // Asked as the paste arrives, so it follows the setting as it is then.
    keepPasted: stored =>
      (formatBar.get().customColours ? wordColoursOnly : siteColoursOnly)(
        stored
      ).style,
  };
}

/**
 * How an editor holds the site's colours on words: what stored words are drawn
 * as, what is stored back, and what a paste keeps of them, where the host
 * serves the site's styles. With the colours themselves as custom properties,
 * for a passage attached to `element`, outside the canvas: only the canvas page
 * carries the site's own sheet. They are in the admin's theme there, which is
 * the background the words are on.
 */
export function useWordColourForms(element: Element | null): {
  readonly forms: FormatInlineStyles | undefined;
  readonly properties: React.CSSProperties;
} {
  const inputs = useCanvasInputs();
  const sheet = siteSheetOf(inputs);
  // The prefix the canvas page's own colours are written under, found as the
  // renderer finds it (`siteSurface` in canvas-site-surface).
  const stated =
    sheet === undefined
      ? undefined
      : sharedStyleInputs(inputs?.render?.styleContext, sheet).tokenPrefix;
  const { prefix } = resolveTokenPrefix(stated ?? undefined);
  const served = sheet !== undefined;
  const { colours } = useSiteColours(useAdminThemeAt(element));
  return React.useMemo(
    () => ({
      forms: served ? formsUnder(prefix) : undefined,
      properties: Object.fromEntries(
        colours.map(colour => [
          tokenCustomProperty(colour.identity, prefix),
          colour.value,
        ])
      ) as React.CSSProperties,
    }),
    [served, prefix, colours]
  );
}

/**
 * Say how words hold their colours, while the caller is mounted: the forms for
 * a passage opened on the canvas, since the surface that opens one is outside
 * the canvas's inputs, and whether the site lets words take a colour that is
 * not its own, which the full editor reads too.
 */
export function useServeWordColours(custom: boolean): void {
  const { forms } = useWordColourForms(null);
  React.useEffect(
    () => (forms === undefined ? undefined : formatBar.serveWordForms(forms)),
    [forms]
  );
  React.useEffect(() => {
    formatBar.setCustomColours(custom);
    return () => formatBar.setCustomColours(false);
  }, [custom]);
}

/** Whether the site lets words take a colour that is not one of its own. */
export function useCustomWordColours(): boolean {
  return React.useSyncExternalStore(
    formatBar.subscribe,
    () => formatBar.get().customColours,
    () => false
  );
}
