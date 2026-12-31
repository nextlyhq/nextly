"use client";

/**
 * What a colour picker lists, in the one order every picker in a block's
 * settings has: the search; "Recent"; "Not set", which uses the colour the
 * field inherits, named by where it comes from; "None (transparent)" where
 * no colour at all makes sense (a background, a border, an outline, a
 * shadow); the site's colours in their groups; and "Custom color…", folded
 * until the author opens it.
 *
 * A search that is a colour ("white", "#fff", "rgb(0 0 0)") offers "Use
 * #FFFFFF" and "Save as color" first, then the site's colours that are
 * exactly that colour; any other search finds the site's colours by name.
 *
 * Every choice here is one discrete edit the field commits at once: a site
 * colour as a reference to it, so the field stays connected; "Not set" as
 * clearing the field; anything else as the colour it is.
 *
 * @module colour-picker-choices
 */
import {
  isTokenRef,
  resolveSiteTokens,
  type SiteTokenSet,
  type StyleValue,
} from "@nextlyhq/blocks-engine";
import { ColorPicker } from "@nextlyhq/ui";
import { ChevronRight } from "lucide-react";
import * as React from "react";

import { COLOUR_PICKER_WORDS } from "../../glossary/editor-words";
import { colourGroups } from "../../panels/design/colour-groups";
import { useRecentChoices } from "../../panels/design/recent-colours";
import { ColourPair, swatchStyle } from "../../panels/design/variable-swatch";
import {
  ChoiceList,
  type ChoiceGroup,
  type ListedChoice,
} from "../../shared/choice-list";
import {
  colourHexOf,
  colourVariablesMatching,
  searchedColour,
  variableLabel,
  type SearchedColour,
  type SiteVariable,
} from "../../styles/style-colour";

import { InheritedSource, InheritedValue } from "./inherited-value";
import { SaveColourVariableContext } from "./save-colour-variable";

/** One row of the list, and what choosing it does. */
type PickerRow = ListedChoice & {
  readonly row:
    | { readonly kind: "variable"; readonly token: SiteVariable }
    | { readonly kind: "unset" }
    | { readonly kind: "none" }
    | { readonly kind: "use"; readonly value: string }
    | { readonly kind: "save"; readonly colour: SearchedColour };
};

/**
 * The group the rows before the site's colours sit in, drawn with no
 * heading. Its key starts with a character no group name the Design panel
 * gives can, so it never meets one of the site's groups.
 */
const LEADING_GROUP = "\u0000leading";

const UNSET_KEY = "\u0000unset";
const NONE_KEY = "\u0000none";

/** The key of the row a stored value is, marked in the list. */
function currentKeyOf(stored: StyleValue | undefined): string | undefined {
  if (stored === undefined) return UNSET_KEY;
  if (typeof stored === "string") {
    return stored.trim().toLowerCase() === "transparent" ? NONE_KEY : undefined;
  }
  return isTokenRef(stored) ? stored.$token : undefined;
}

/** Each colour's group name, by identity, as the Design panel groups them. */
function groupsOf(tokens: SiteTokenSet | undefined): {
  byIdentity: ReadonlyMap<string, string>;
  groups: ChoiceGroup[];
} {
  const grouped = colourGroups(
    tokens === undefined ? undefined : resolveSiteTokens(tokens)
  );
  return {
    byIdentity: new Map(
      grouped.flatMap(group =>
        group.identities.map(identity => [identity, group.name] as const)
      )
    ),
    // A group's heading is its name as the author typed it, never set in
    // the capitals of the picker's own labels.
    groups: grouped.map(group => ({
      group: group.name,
      heading: group.name,
      typed: true,
    })),
  };
}

/** The rows the picker lists while nothing is searched. */
function restingRows(
  choices: readonly SiteVariable[],
  offersNone: boolean,
  byIdentity: ReadonlyMap<string, string>,
  fallbackGroup: string
): PickerRow[] {
  const leading: PickerRow[] = [
    {
      key: UNSET_KEY,
      label: COLOUR_PICKER_WORDS.notSet,
      group: LEADING_GROUP,
      row: { kind: "unset" },
    },
  ];
  if (offersNone) {
    leading.push({
      key: NONE_KEY,
      label: COLOUR_PICKER_WORDS.none,
      group: LEADING_GROUP,
      row: { kind: "none" },
    });
  }
  return [
    ...leading,
    ...choices.map(token =>
      variableRow(token, choices, byIdentity, fallbackGroup)
    ),
  ];
}

function variableRow(
  token: SiteVariable,
  choices: readonly SiteVariable[],
  byIdentity: ReadonlyMap<string, string>,
  fallbackGroup: string
): PickerRow {
  return {
    // The IDENTITY as the key, which keeps a row stable across a rename.
    key: token.identity,
    // Qualified only where another listed colour shares its name.
    label: variableLabel(token, choices),
    group: byIdentity.get(token.identity) ?? fallbackGroup,
    row: { kind: "variable", token },
  };
}

/**
 * The rows a search shows: for a colour, "Use …", "Save as color" where the
 * host can store one, then the site's colours that are exactly it; for any
 * other text, the leading rows whose words hold it and the site's colours
 * it names, best first.
 */
function searchedRows(
  query: string,
  resting: readonly PickerRow[],
  choices: readonly SiteVariable[],
  offers: { canSave: boolean; none: boolean }
): readonly PickerRow[] {
  const text = query.trim();
  if (text === "") return resting;
  const byKey = new Map(resting.map(row => [row.key, row]));
  const listed = (token: SiteVariable): PickerRow[] => {
    const row = byKey.get(token.identity);
    return row === undefined ? [] : [row];
  };
  const colour = searchedColour(text, choices);
  // "transparent" is None by another name, offered only where None is.
  if (colour !== undefined && colour.value === "transparent" && !offers.none) {
    return colour.saved.flatMap(listed);
  }
  if (colour !== undefined) {
    const rows: PickerRow[] = [
      {
        key: "\u0000use",
        label: `${COLOUR_PICKER_WORDS.use} ${colour.value}`,
        group: LEADING_GROUP,
        row: { kind: "use", value: colour.value },
      },
    ];
    if (offers.canSave) {
      rows.push({
        key: "\u0000save",
        label: COLOUR_PICKER_WORDS.saveAs,
        group: LEADING_GROUP,
        row: { kind: "save", colour },
      });
    }
    return [...rows, ...colour.saved.flatMap(listed)];
  }
  const needle = text.toLowerCase();
  const leading = resting.filter(
    row =>
      row.group === LEADING_GROUP && row.label.toLowerCase().includes(needle)
  );
  return [
    ...leading,
    ...colourVariablesMatching(text, choices).flatMap(match =>
      listed(match.variable)
    ),
  ];
}

/** A row's swatch and words. */
function PickerRowView({
  row,
  inherited,
  source,
}: {
  row: PickerRow;
  /** The colour the field inherits, painted on "Not set". */
  inherited: string | undefined;
  /** Where it comes from, said on "Not set". */
  source: string | undefined;
}): React.JSX.Element {
  const { row: what } = row;
  if (what.kind === "variable") {
    return (
      <>
        <span
          className="nx-vars__swatch nx-vars__swatch--main"
          aria-hidden="true"
          // The RESOLVED colour in the mode the canvas shows, never the raw
          // value, which would resolve against the inspector.
          style={swatchStyle(what.token.swatch)}
        />
        <span className="nx-style-inspector__variable-name">{row.label}</span>
        <ColourPair {...what.token.pair} />
      </>
    );
  }
  const swatch =
    what.kind === "unset"
      ? colourHexOf(inherited, undefined)
      : what.kind === "use"
        ? colourHexOf(what.value, undefined)
        : what.kind === "save"
          ? colourHexOf(what.colour.value, undefined)
          : undefined;
  return (
    <>
      <span
        className="nx-vars__swatch nx-vars__swatch--main"
        aria-hidden="true"
        data-row={what.kind}
        style={swatchStyle(swatch)}
      />
      <span className="nx-style-inspector__variable-name">{row.label}</span>
      {what.kind === "unset" && source !== undefined ? (
        <span className="nx-style-inspector__row-note">{source}</span>
      ) : null}
    </>
  );
}

/** One Recent swatch: what it writes, what it is called, how it is painted. */
interface RecentSwatch {
  readonly key: string;
  readonly value: StyleValue;
  readonly label: string;
  readonly paint: string | undefined;
}

/**
 * The Recent swatches: each colour as it is listed, and each site colour by
 * its current name and colour; a site colour the site no longer has is left
 * out, since nothing could draw or connect it.
 */
function recentSwatches(
  recent: readonly StyleValue[],
  choices: readonly SiteVariable[]
): RecentSwatch[] {
  return recent.flatMap((value): RecentSwatch[] => {
    if (typeof value === "string") {
      return [{ key: value, value, label: value, paint: value }];
    }
    const identity = isTokenRef(value) ? value.$token : undefined;
    const token = choices.find(choice => choice.identity === identity);
    if (token === undefined) return [];
    return [
      {
        key: `variable:${token.identity}`,
        value: { $token: token.identity },
        label: variableLabel(token, choices),
        paint: token.swatch,
      },
    ];
  });
}

/**
 * "Recent": the last colours this author applied on this site, newest
 * first, site colours among them. Shown while there are none too, saying
 * what will appear, so the place is known.
 */
function RecentRow({
  choices,
  onPick,
}: {
  choices: readonly SiteVariable[];
  onPick: (value: StyleValue) => void;
}): React.JSX.Element {
  const headingId = React.useId();
  const swatches = recentSwatches(useRecentChoices(), choices);
  return (
    <div
      className="nx-style-inspector__recent"
      role="group"
      aria-labelledby={headingId}
    >
      <p className="nx-style-inspector__recent-heading" id={headingId}>
        {COLOUR_PICKER_WORDS.recent}
      </p>
      {swatches.length === 0 ? (
        <p className="nx-vars__note nx-style-inspector__recent-none">
          {COLOUR_PICKER_WORDS.recentEmpty}
        </p>
      ) : (
        <div className="nx-style-inspector__recent-list">
          {swatches.map(swatch => (
            <button
              key={swatch.key}
              type="button"
              className="nx-style-inspector__swatch"
              aria-label={swatch.label}
              title={swatch.label}
              data-variable={typeof swatch.value === "string" ? undefined : ""}
              style={swatchStyle(swatch.paint)}
              onClick={() => onPick(swatch.value)}
            />
          ))}
        </div>
      )}
    </div>
  );
}

/** What a colour picker's list is drawn from. */
export interface ColourListing {
  /** The site's colours the field may hold, in the site's order. */
  readonly choices: readonly SiteVariable[];
  /** The site's tokens, which the colours' groups are read from. */
  readonly tokens: SiteTokenSet | undefined;
  /** Whether the site's colours have arrived. */
  readonly read: boolean;
  /** What the field holds, marked in the list. */
  readonly stored: StyleValue | undefined;
  /** Whether "None (transparent)" is offered: never on a text colour. */
  readonly offersNone: boolean;
}

/**
 * The search, Recent and the list, in that order. `onChoose` is handed a
 * site colour as a reference, `null` for "Not set", or a colour as written;
 * `onChosen` closes the picker once a choice has been made.
 */
export function ColourChoices({
  listing,
  onChoose,
  onChosen,
}: {
  listing: ColourListing;
  onChoose: (value: StyleValue | null) => void;
  onChosen: () => void;
}): React.JSX.Element {
  const { choices, tokens, read, stored, offersNone } = listing;
  const save = React.useContext(SaveColourVariableContext);
  const inherited = React.useContext(InheritedValue);
  const source = React.useContext(InheritedSource);
  const [query, setQuery] = React.useState("");
  const [saving, setSaving] = React.useState(false);
  const [refused, setRefused] = React.useState(false);
  const area = React.useRef<HTMLDivElement>(null);
  // The height the list had at rest, held while a search narrows it, so the
  // popover keeps its size and side under the author's typing.
  const [held, setHeld] = React.useState<number | undefined>(undefined);
  // Whether this list is still drawn: a save answered after the picker
  // closed connects nothing, since the author may have set the field since.
  const drawn = React.useRef(true);
  React.useEffect(() => {
    drawn.current = true;
    return () => {
      drawn.current = false;
    };
  }, []);
  const { byIdentity, groups } = React.useMemo(
    () => groupsOf(tokens),
    [tokens]
  );
  const fallbackGroup = groups.at(-1)?.group ?? COLOUR_PICKER_WORDS.list;
  const resting = restingRows(choices, offersNone, byIdentity, fallbackGroup);
  const listedGroups: ChoiceGroup[] = [
    { group: LEADING_GROUP, heading: "" },
    ...(groups.length === 0 ? [{ group: fallbackGroup, heading: "" }] : groups),
  ];
  const choose = (value: StyleValue | null): void => {
    onChoose(value);
    onChosen();
  };
  /*
   * "Save as color": the colour is stored as one of the site's colours, and
   * only then is the field connected to it, so a refused save leaves the
   * field as it was and says so. Made on this press alone, never while the
   * search is typed.
   */
  const saveColour = (colour: SearchedColour): void => {
    if (save === undefined || saving) return;
    setSaving(true);
    setRefused(false);
    void save({ name: colour.name, value: colour.value }).then(
      identity => {
        if (!drawn.current) return;
        setSaving(false);
        if (identity === undefined) setRefused(true);
        else choose({ $token: identity });
      },
      () => {
        if (!drawn.current) return;
        setSaving(false);
        setRefused(true);
      }
    );
  };
  const pick = (row: PickerRow): void => {
    const { row: what } = row;
    if (what.kind === "variable") choose({ $token: what.token.identity });
    else if (what.kind === "unset") choose(null);
    else if (what.kind === "none") choose("transparent");
    else if (what.kind === "use") choose(what.value);
    else saveColour(what.colour);
  };
  return (
    <div
      className="nx-style-inspector__variables"
      ref={area}
      style={held === undefined ? undefined : { minHeight: `${held}px` }}
    >
      <ChoiceList<PickerRow>
        choices={resting}
        currentKey={currentKeyOf(stored)}
        onPick={pick}
        label={COLOUR_PICKER_WORDS.list}
        searchLabel={COLOUR_PICKER_WORDS.search}
        noMatch={COLOUR_PICKER_WORDS.noMatch}
        // Searched in every picker, however few colours the site has: the
        // search is also where a colour is typed to use or save.
        searchFrom={0}
        // Grouped at rest; a search lists its answers best first, in one run,
        // so the best match leads wherever its group is.
        groups={query.trim() === "" ? listedGroups : undefined}
        search={{
          filter: (rows, typed) =>
            searchedRows(typed, rows, choices, {
              canSave: save !== undefined,
              none: offersNone,
            }).map(row =>
              row.row.kind === "save" && saving
                ? { ...row, label: COLOUR_PICKER_WORDS.saving, disabled: true }
                : row
            ),
          onQuery: typed => {
            // Measured as the search starts, while the list is still whole.
            if (typed.trim() === "") setHeld(undefined);
            else if (query.trim() === "") setHeld(area.current?.offsetHeight);
            setQuery(typed);
            setRefused(false);
          },
        }}
        // Recent sits under the search while nothing is searched; a search
        // shows only what answers it.
        leading={
          query.trim() === "" ? (
            <RecentRow choices={choices} onPick={value => choose(value)} />
          ) : null
        }
        choiceClassName="nx-style-inspector__variable"
        renderChoice={row => (
          <PickerRowView row={row} inherited={inherited} source={source} />
        )}
      />
      {refused ? (
        <p className="nx-inspector__note" role="alert">
          {COLOUR_PICKER_WORDS.saveRefused}
        </p>
      ) : null}
      {read ? (
        choices.length === 0 ? (
          <p className="nx-vars__note nx-style-inspector__no-variables">
            {COLOUR_PICKER_WORDS.noColours}
          </p>
        ) : null
      ) : (
        // Not yet arrived is not the same as none.
        <p
          className="nx-vars__note nx-style-inspector__no-variables"
          role="status"
        >
          {COLOUR_PICKER_WORDS.reading}
        </p>
      )}
    </div>
  );
}

/**
 * "Custom color…", at the end of the picker: a button that opens the raw
 * picker in place, for the exception a site colour does not cover. Folded
 * whenever the picker opens, whatever the field holds.
 */
export function CustomColour({
  open,
  onToggle,
  shown,
  unrepresented,
  fallback,
  onColour,
}: {
  open: boolean;
  onToggle: () => void;
  /** The resolved colour, or `undefined` when nothing here can resolve one. */
  shown: string | undefined;
  /** Whether the stored value is one the picker cannot show. */
  unrepresented: boolean;
  /** Where the raw picker starts for a value it cannot show. */
  fallback: string;
  onColour: (hex: string) => void;
}): React.JSX.Element {
  const regionId = React.useId();
  return (
    <div className="nx-style-inspector__custom">
      <button
        type="button"
        className="nx-style-inspector__custom-toggle"
        aria-expanded={open}
        aria-controls={regionId}
        onClick={onToggle}
      >
        <span
          className="nx-vars__swatch nx-style-inspector__custom-swatch"
          aria-hidden="true"
        />
        <span>{COLOUR_PICKER_WORDS.custom}</span>
        <ChevronRight aria-hidden="true" size={14} />
      </button>
      {open ? (
        <div className="nx-style-inspector__custom-body" id={regionId}>
          {unrepresented ? (
            <p className="nx-inspector__note">
              {COLOUR_PICKER_WORDS.unrepresented}
            </p>
          ) : null}
          <ColorPicker
            // A fallback only where nothing could be resolved, and it is
            // never WRITTEN by being shown: the picker reports a colour only
            // once the author moves something.
            color={shown ?? fallback}
            showAlpha
            onColorChange={onColour}
          />
        </div>
      ) : null}
    </div>
  );
}
