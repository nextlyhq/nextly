/**
 * What the translation page reads of a document's texts beside the form: each
 * text's values per language and the languages it may be translated from,
 * where the server lists no sources for it, and the containers that hold texts
 * to write.
 *
 * Its own module so the translation queue, which writes one of the page's
 * texts at a time, reads them by the same answers as the page.
 *
 * @module components/features/translations/page/text-sources
 */

import {
  heldValue,
  textLevel,
  textPerLanguage,
  type TextLevel,
} from "./nested-text";
import { eligibleSources, type SourceFacts } from "./source-eligibility";
import type { TranslationField } from "./translation-fields";
import type { DocumentRow } from "./useTranslationDocument";

/** What the page's own answer about a text's sources is read from. */
export interface PageSourcesRead {
  facts: SourceFacts;
  nested: readonly TranslationField[];
  /** Reads the form's rows, which a text's own row is known by. */
  readRows: () => Readonly<Record<string, unknown>>;
}

/** A text's values per language, and the languages it may come from. */
export interface PageSources {
  /** Each language's value at a path. */
  valuesAt: (path: string) => Readonly<Record<string, unknown>>;
  eligibleFor: (path: string) => string[];
}

/**
 * The page's own answer, for a text the server says no sources of: from the
 * languages' standing, and for a text inside a container, from the same row of
 * the other language; what is recorded of where it came from is the container's.
 */
export function pageSources({
  facts,
  nested,
  readRows,
}: PageSourcesRead): PageSources {
  const containerAt = (path: string) =>
    nested.find(({ name }) => path.startsWith(`${name}.`));
  const valuesAt: PageSources["valuesAt"] = path => {
    const container = containerAt(path);
    return container === undefined
      ? (facts.values[path] ?? {})
      : textPerLanguage(
          container,
          path,
          facts.values[container.name] ?? {},
          readRows()
        );
  };
  const eligibleFor: PageSources["eligibleFor"] = path => {
    const container = containerAt(path);
    return container === undefined
      ? eligibleSources(path, facts)
      : eligibleSources(container.name, {
          ...facts,
          values: { [container.name]: valuesAt(path) },
        });
  };
  return { valuesAt, eligibleFor };
}

/** The containers that hold something, with the text inside each. */
export function textLevels(
  nested: readonly TranslationField[],
  written: DocumentRow,
  form: { getValues: () => Readonly<Record<string, unknown>> }
): ReadonlyMap<string, TextLevel> {
  // The rows as the form has them, which only a read of the document changes.
  const shown = form.getValues();
  return new Map(
    nested.flatMap(container => {
      // Nothing in every language, and no row or instance to write it in.
      if (heldValue(container.field, written[container.name]) === null) {
        return [];
      }
      const level = textLevel(container, shown[container.name]);
      return level === undefined ? [] : [[container.name, level] as const];
    })
  );
}
