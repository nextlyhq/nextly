/**
 * The text a queue item writes, as the translation page would draw it: the
 * field itself, or the text inside its container whose unit is the item's,
 * found through the form's rows, since the server names a row by its id and
 * the form by its place. And what the server and the page say of it.
 *
 * @module components/features/translations/queue/useItemText
 */

import { useMemo, useState } from "react";

import type { LocaleTranslationMeta } from "@admin/components/features/entries/translation-meta";
import type {
  NestedText,
  TextLevel,
} from "@admin/components/features/translations/page/nested-text";
import type { SourceFacts } from "@admin/components/features/translations/page/source-eligibility";
import { textLevels } from "@admin/components/features/translations/page/text-sources";
import {
  valuesPerLanguage,
  type TranslationField,
} from "@admin/components/features/translations/page/translation-fields";
import type { TranslationLanguage } from "@admin/components/features/translations/page/TranslationFieldRow";
import {
  unitAt,
  type unitsByAddress,
} from "@admin/components/features/translations/page/units";
import type {
  DocumentRow,
  TranslationSchema,
} from "@admin/components/features/translations/page/useTranslationDocument";
import type { useLocalization } from "@admin/hooks/useLocalization";
import type { TranslationUnit } from "@admin/services/translationUnits";

import { levelTo, nestedTextOf, type ItemPlace } from "./queue-texts";

/** What the item reads its text from. */
interface ItemTextRead {
  place: ItemPlace;
  /** The one container the item writes, or none. */
  nested: readonly TranslationField[];
  written: DocumentRow;
  form: { getValues: () => Readonly<Record<string, unknown>> };
  listed: ReturnType<typeof unitsByAddress>;
  /** The item's path, as the queue lists it. */
  path: string;
}

/** The text inside the item's container whose unit is the item's, or none. */
function foundInside(read: ItemTextRead): {
  level: TextLevel | undefined;
  found: NestedText | undefined;
} {
  if (read.place.kind !== "inside")
    return { level: undefined, found: undefined };
  const level = textLevels(read.nested, read.written, read.form).get(
    read.place.container.name
  );
  return {
    level,
    found: nestedTextOf(level, read.listed, read.form.getValues(), read.path),
  };
}

/** A text found inside the item's container, with the levels leading to it. */
interface FoundText {
  found: NestedText;
  shownLevel: TextLevel | undefined;
}

/**
 * The item's text, and the levels leading to it where it is inside a
 * container. The text last found, and the levels that led to it, are held
 * while its words are unsaved: a fresh read that no longer lists it (its row
 * removed, left out, or its container emptied) never takes the words typed in
 * it, and `keptUnlisted` says so.
 */
export function useItemText(read: ItemTextRead & { dirty: boolean }): {
  text: TranslationField | undefined;
  shownLevel: TextLevel | undefined;
  keptUnlisted: boolean;
} {
  const { level, found } = foundInside(read);
  const [last, setLast] = useState<FoundText | undefined>(undefined);
  if (found !== undefined && found.path !== last?.found.path) {
    setLast({ found, shownLevel: levelToFound(level, found) });
  }
  if (read.place.kind === "row") {
    return { text: read.place.row, shownLevel: undefined, keptUnlisted: false };
  }
  if (found === undefined && read.dirty && last !== undefined) {
    return { ...keptText(level, last), keptUnlisted: true };
  }
  if (found === undefined) {
    return { text: undefined, shownLevel: undefined, keptUnlisted: false };
  }
  return {
    text: textOf(found),
    shownLevel: levelToFound(level, found),
    keptUnlisted: false,
  };
}

/** The text as the item's form writes it, named by its place in the form. */
function textOf(found: NestedText): TranslationField {
  return { field: found.field, name: found.path, label: found.label };
}

/** The levels of `level` that lead to `found`, where `level` holds them. */
function levelToFound(
  level: TextLevel | undefined,
  found: NestedText
): TextLevel | undefined {
  return level === undefined ? undefined : levelTo(level, found.path);
}

/**
 * A held text, drawn in the levels a fresh read still gives it, else the ones
 * it was last found in: a container the read finds emptied gives none, while
 * the form still holds the row and the words typed in it.
 */
function keptText(
  level: TextLevel | undefined,
  last: FoundText
): { text: TranslationField; shownLevel: TextLevel | undefined } {
  return {
    text: textOf(last.found),
    shownLevel: levelToFound(level, last.found) ?? last.shownLevel,
  };
}

/**
 * Whether the form still holds the item's text: a container saved over a newer
 * document keeps only the rows still there, so a text whose row is gone was
 * not written.
 */
export function stillWritten(read: ItemTextRead): boolean {
  return read.place.kind === "row" || foundInside(read).found !== undefined;
}

/** What the server and the page say of the item's text. */
export function textFacts(args: {
  place: ItemPlace;
  text: TranslationField | undefined;
  /** The item's path, which a text the form no longer holds is asked by. */
  path: string;
  listed: ReturnType<typeof unitsByAddress>;
  shownRows: Readonly<Record<string, unknown>>;
  /** The page's own answer, where the server names no sources. */
  eligibleFor: (path: string) => string[];
  /** What is recorded of the language's fields. */
  recorded: LocaleTranslationMeta["fields"];
  readOnly: boolean;
}): {
  unit: TranslationUnit | undefined;
  eligible: readonly string[];
  outOfDate: boolean;
  rowReadOnly: boolean;
} {
  const { place, text, listed, shownRows, recorded } = args;
  // Asked of the rows the form holds, so the answer and the save are made of
  // the same shapes: a repeater's unit is found through its row's id.
  const unit =
    text === undefined ? undefined : unitAt(listed, text.name, shownRows);
  const eligible =
    unit?.sources?.map(({ locale }) => locale) ??
    args.eligibleFor(text?.name ?? args.path);
  // Recorded of a field of its own; a text inside a container is told by its
  // unit, as the page tells it.
  const isOutOfDate =
    place.kind === "row" && recorded?.[place.row.name]?.outOfDate === true;
  return {
    unit,
    eligible,
    outOfDate: unit === undefined ? isOutOfDate : unit.outOfDate === true,
    rowReadOnly: args.readOnly || text === undefined || unit?.canEdit === false,
  };
}

/**
 * An item of a field of its own writes no container's texts, and one of a text
 * inside a container writes no field of its own. One array for every render:
 * the form derives its starting values from them, and a clean form is reset
 * whenever those change, so a new array per render would reset it each time.
 */
const NONE: readonly TranslationField[] = [];

/** What the item's form writes: its one field, or the one container its text is in. */
export function useItemShape(place: ItemPlace): {
  rows: readonly TranslationField[];
  nested: readonly TranslationField[];
} {
  return useMemo(
    () =>
      place.kind === "row"
        ? { rows: [place.row], nested: NONE }
        : { rows: NONE, nested: [place.container] },
    [place]
  );
}

/**
 * The facts the item's sources are chosen from, read the way the page reads
 * them: the server's list first, and where it names none, the languages'
 * standing. No other language's values where the reader may read only this one.
 */
export function useSourceFacts(
  site: ReturnType<typeof useLocalization>,
  target: TranslationLanguage,
  live: DocumentRow | undefined,
  translations: SourceFacts["translations"],
  schema: TranslationSchema
): SourceFacts {
  return useMemo<SourceFacts>(
    () => ({
      locales: site.locales,
      defaultLocale: site.defaultLocale,
      target: target.code,
      values: live === undefined ? {} : valuesPerLanguage(live),
      translations,
      hasStatus: schema.hasStatus,
      status: typeof live?.status === "string" ? live.status : undefined,
    }),
    [
      site.locales,
      site.defaultLocale,
      target.code,
      live,
      translations,
      schema.hasStatus,
    ]
  );
}
