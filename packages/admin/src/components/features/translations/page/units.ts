/**
 * The server's list of a document's texts, read by the place each stands in the
 * form. The list names a row by its id and the form by its place, so a text is
 * found through the form's own rows: one moved, added or removed since the list
 * was read never takes another row's answer.
 *
 * A text the list leaves out has no answer here, and is judged by what the page
 * reads itself.
 *
 * @module components/features/translations/page/units
 */

import { rowKeys } from "@admin/components/features/entries/container-text";
import type {
  TranslationUnit,
  UnitSegment,
} from "@admin/services/translationUnits";

/** The units of a document, by where each is. */
type UnitsByAddress = ReadonlyMap<string, TranslationUnit>;

/** An address as one key, whatever order its parts' own keys came in. */
function addressKey(address: readonly UnitSegment[]): string {
  return JSON.stringify(
    address.map(segment => {
      if ("field" in segment) return ["field", segment.field];
      if ("row" in segment) return ["row", segment.row];
      return ["node", segment.node, segment.prop];
    })
  );
}

export function unitsByAddress(
  units: readonly TranslationUnit[]
): UnitsByAddress {
  return new Map(units.map(unit => [addressKey(unit.address), unit]));
}

function valueIn(value: unknown, name: string): unknown {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)[name]
    : undefined;
}

/**
 * The address of the text at `path` of the form `shown`, or undefined where it
 * stands in a row no id tells from the others, which keeps no language's text.
 */
function addressAt(
  path: string,
  shown: Readonly<Record<string, unknown>>
): UnitSegment[] | undefined {
  const address: UnitSegment[] = [];
  let at: unknown = shown;
  for (const step of path.split(".")) {
    if (Array.isArray(at)) {
      const row = rowKeys(at)[Number(step)];
      if (row === undefined) return undefined;
      address.push({ row });
    } else {
      address.push({ field: step });
    }
    at = valueIn(at, step);
  }
  return address;
}

/** The unit of the text at `path` of the form `shown`. */
export function unitAt(
  units: UnitsByAddress,
  path: string,
  shown: Readonly<Record<string, unknown>>
): TranslationUnit | undefined {
  const address = addressAt(path, shown);
  return address === undefined ? undefined : units.get(addressKey(address));
}
