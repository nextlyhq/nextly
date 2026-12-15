/**
 * The site's installed fonts, in the admin's standard table: Font (drawn in
 * itself), From, Styles and Used, with Remove in each removable row's menu.
 *
 * Removing asks first, every time, and says what the removal touches: the
 * jobs the font does ("Headings", "Body text"), how many places use it, and
 * each variable whose text falls back. A font a job uses can be removed once
 * the author has read that and said yes: its text falls back to the next
 * font in its list, as it would for any missing font.
 *
 * @module font-table
 */
import { cssString, type FontFaceDef } from "@nextlyhq/blocks-engine";
import { DataTableView, type NextlyColumn } from "@nextlyhq/plugin-sdk/admin";
import * as React from "react";

import { FONT_JOB_WORDS } from "../../glossary/editor-words";
import { USAGE_COUNT_WORDS } from "../../glossary/words";
import { listedWords } from "../../styles/shared-style-library";

import {
  cutName,
  FAMILY_FROM_WORDS,
  SPECIMEN,
  specimenText,
  specimenWeight,
  type SiteFamily,
} from "./font-library";
import {
  FallbackList,
  placesUsed,
  type FamilyUsesHere,
} from "./font-uses-view";
import { KeepOrRemove, Refusal, useRefusableWrite } from "./panel-actions";
import { usePanelFont } from "./panel-fonts";
import { variableStatus } from "./variable-usage";

/** What a row's Used says of a font nothing is known to use. */
const NOT_USED = "Not used";

/** The jobs a font does, by their names: "Headings", "Body text". */
function jobsOf(here: FamilyUsesHere): string[] {
  // Headings first, as the jobs above the table list them.
  return (["heading", "body"] as const)
    .filter(role => here.uses.roles.includes(role))
    .map(role => FONT_JOB_WORDS[role]);
}

export interface FontTableProps {
  readonly families: readonly SiteFamily[];
  /** Where each family is used, by its key. */
  readonly usesOf: (key: string) => FamilyUsesHere;
  /** Shown, never changed: no Remove. */
  readonly readOnly: boolean;
  /**
   * Remove a family's stored faces; resolves to a message when refused.
   * Absent, no Remove.
   */
  readonly onRemoveFamily:
    | ((family: SiteFamily) => Promise<string | undefined>)
    | undefined;
  /** Opens the variables a font's places are counted through. */
  readonly onOpenTokens: (() => void) | undefined;
  /** Where focus goes once a font is removed and its row is gone. */
  readonly onRemoved: () => void;
}

/**
 * The installed fonts, one row each in name order, and the question a
 * Remove asks above them.
 */
export function FontTable({
  families,
  usesOf,
  readOnly,
  onRemoveFamily,
  onOpenTokens,
  onRemoved,
}: FontTableProps): React.JSX.Element {
  const [asking, setAsking] = React.useState<string | null>(null);
  // The font asked about now, for a removal that answers after a later ask.
  const asked = React.useRef(asking);
  asked.current = asking;
  const rows = React.useMemo(
    () =>
      [...families].sort((a, b) =>
        a.family.localeCompare(b.family, undefined, { sensitivity: "base" })
      ),
    [families]
  );
  const removing = rows.find(family => family.key === asking);
  const removes = (family: SiteFamily): boolean =>
    !readOnly && family.removable && onRemoveFamily !== undefined;
  // Every column declares its width, so the table is laid out by them and
  // not by its rows: a long font name wraps in its own column instead of
  // pushing Used and the row's actions out of sight. Together with the
  // details and actions columns they fit the builder's Settings, at its
  // narrowest; a wider screen shares the extra room among them.
  const columns: NextlyColumn<SiteFamily>[] = [
    {
      name: "family",
      header: "Font",
      width: 192,
      cell: ({ row }) => <FontName family={row} />,
    },
    {
      name: "origin",
      header: "From",
      width: 96,
      cell: ({ row }) => FAMILY_FROM_WORDS[row.origin],
    },
    {
      name: "styles",
      header: "Styles",
      width: 80,
      cell: ({ row }) => row.styles,
    },
    {
      name: "used",
      header: "Used",
      width: 104,
      cell: ({ row }) => (
        <UsedCell here={usesOf(row.key)} onOpenTokens={onOpenTokens} />
      ),
    },
  ];
  return (
    <>
      {removing === undefined || onRemoveFamily === undefined ? null : (
        // One question per font: keyed, so a refusal or a pending answer
        // for one font never shows on the next font's question.
        <RemoveFont
          key={removing.key}
          family={removing}
          here={usesOf(removing.key)}
          onKeep={() => setAsking(null)}
          onRemove={async () => {
            const refusal = await onRemoveFamily(removing);
            // A removal answering after the author asked about another
            // font leaves that question open, and focus with it.
            if (refusal === undefined && asked.current === removing.key) {
              setAsking(null);
              onRemoved();
            }
            return refusal;
          }}
        />
      )}
      <DataTableView<SiteFamily>
        columns={columns}
        rows={rows}
        getRowId={family => family.key}
        rowDetail={{ render: family => <FontDetails family={family} /> }}
        rowActions={family =>
          removes(family)
            ? [
                {
                  id: "remove",
                  label: "Remove",
                  destructive: true,
                  onSelect: chosen => setAsking(chosen.key),
                },
              ]
            : []
        }
      />
    </>
  );
}

/**
 * A family as a stack, escaped as the site sheet writes the same name, or a
 * legal family with a quote in it would draw in the fallback.
 */
function quotedFamily(family: string): string {
  return `"${cssString(family)}"`;
}

/**
 * A family's font as previews draw it: the site's face, loaded into the
 * builder under a name only previews use (`panel-fonts`).
 */
function useFamilyFont(family: {
  readonly family: string;
  readonly faces: readonly FontFaceDef[];
}): string {
  return (
    usePanelFont(quotedFamily(family.family), family.faces) ??
    quotedFamily(family.family)
  );
}

/** A font's name, drawn in itself, so the table shows what it looks like. */
function FontName({ family }: { family: SiteFamily }): React.JSX.Element {
  const drawn = useFamilyFont(family);
  return (
    <span
      className="nx-font-table__name"
      style={{ fontFamily: drawn }}
      data-font-family={family.key}
    >
      {family.family}
    </span>
  );
}

/** A face's own descriptors, so a specimen draws in that exact face. */
function faceStyle(face: FontFaceDef, drawn: string): React.CSSProperties {
  const weight = specimenWeight(face.weight);
  return {
    fontFamily: drawn,
    ...(weight === undefined ? {} : { fontWeight: weight }),
    ...(face.style === undefined ? {} : { fontStyle: face.style }),
  };
}

/** Where a family came from, as its row's From says it, with its licence. */
function sourceLine(family: SiteFamily): string {
  const from = FAMILY_FROM_WORDS[family.origin];
  return family.licence === undefined ? from : `${from} · ${family.licence}`;
}

/**
 * A row's details: a sample and each style, drawn in the face it names, so
 * a style the site has no file for shows the fallback; and where it came
 * from, with its licence.
 */
function FontDetails({ family }: { family: SiteFamily }): React.JSX.Element {
  const drawn = useFamilyFont(family);
  const first = family.faces[0];
  const cuts = new Map<string, FontFaceDef>();
  for (const face of family.faces) {
    const name = cutName(face.weight, face.style);
    if (!cuts.has(name)) cuts.set(name, face);
  }
  return (
    <div className="nx-font-table__details">
      <p
        className="nx-fonts__sample"
        style={first === undefined ? undefined : faceStyle(first, drawn)}
      >
        {first === undefined ? SPECIMEN : specimenText(first)}
      </p>
      <ul className="nx-fonts__styles" aria-label="Styles">
        {[...cuts].map(([name, face]) => (
          <li key={name} style={faceStyle(face, drawn)}>
            {name}
          </li>
        ))}
      </ul>
      <p className="nx-fonts__meta">{sourceLine(family)}</p>
    </div>
  );
}

/**
 * What Used says of a font no job uses and no counted place is known to:
 * "Not used" only where that is known, because no variable names the font or
 * every page has been counted. While its variables' count is missing (not
 * read yet, or its read failed) or partial, a page not counted may use it, so
 * it says what the variables' own rows say ("Not counted yet"): a font that
 * reads as unused is one an author takes as safe to remove.
 */
function noUseWords(here: FamilyUsesHere): string {
  if (here.uses.counted.length === 0) return NOT_USED;
  if (here.reach === undefined) return USAGE_COUNT_WORDS.notCountedYet;
  return here.reach.complete ? NOT_USED : variableStatus(here.reach);
}

/** What a row's Used says: its jobs, then its places, or how far it is used. */
function UsedCell({
  here,
  onOpenTokens,
}: {
  here: FamilyUsesHere;
  onOpenTokens: (() => void) | undefined;
}): React.JSX.Element {
  const jobs = jobsOf(here);
  const places = placesUsed(here.reach);
  if (jobs.length === 0 && places === undefined) return <>{noUseWords(here)}</>;
  return (
    <span className="nx-font-table__used">
      {jobs.join(", ")}
      {jobs.length > 0 && places !== undefined ? " · " : null}
      {places === undefined ? null : onOpenTokens === undefined ? (
        places
      ) : (
        <button type="button" className="nx-vars__link" onClick={onOpenTokens}>
          {places}
        </button>
      )}
    </span>
  );
}

/**
 * Remove, asked first: where the font is used, what its text falls back
 * to, and that the files stay; then Keep or Remove.
 */
function RemoveFont({
  family,
  here,
  onKeep,
  onRemove,
}: {
  family: SiteFamily;
  here: FamilyUsesHere;
  onKeep: () => void;
  onRemove: () => Promise<string | undefined>;
}): React.JSX.Element {
  const { busy, refusal, run } = useRefusableWrite();
  const name = family.family;
  const ask = React.useRef<HTMLDivElement>(null);
  // The question takes focus, so the keyboard is where the answer is.
  React.useEffect(() => {
    ask.current?.focus();
  }, [name]);
  return (
    <div
      ref={ask}
      tabIndex={-1}
      className="nx-vars-editor__confirm nx-font-table__ask"
      role="group"
      aria-label={`Remove ${name}`}
    >
      <Refusal refusal={refusal} />
      <p>{removalWords(family, here)}</p>
      <FallbackList here={here} />
      <p>The files stay in your media library.</p>
      <KeepOrRemove
        busy={busy}
        onKeep={onKeep}
        onRemove={() => void run(onRemove)}
        removeLabel={`Remove ${name}`}
      />
    </div>
  );
}

/** What a Remove asks first: where the font is used, and what its text does. */
function removalWords(family: SiteFamily, here: FamilyUsesHere): string {
  const name = family.family;
  if (family.origin === "code") {
    return `Remove the ${name} styles you added here? Styles from your site’s code stay.`;
  }
  const jobs = jobsOf(here);
  const places = placesUsed(here.reach);
  const used = [
    ...(jobs.length === 0 ? [] : [`It’s used for ${listedWords(jobs)}.`]),
    ...(places === undefined
      ? []
      : [`It’s ${places.charAt(0).toLowerCase()}${places.slice(1)}.`]),
  ];
  const falls =
    here.uses.variables.length > 0
      ? []
      : ["Text set in it falls back to the next font in its list."];
  return [`Remove ${name}?`, ...used, ...falls].join(" ");
}
