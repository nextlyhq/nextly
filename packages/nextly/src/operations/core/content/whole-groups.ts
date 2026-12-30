/**
 * The groups and lists of an input that are given as a whole without saying what becomes of what
 * is in them: a group given as `{}`, and in a change that waits as a draft, one given as `null`, or
 * a list given so. Any other group is completed from the entry before it is saved, so what it
 * leaves out stays.
 *
 * @module operations/core/content/whole-groups
 * @experimental
 */
import { readFieldGroupType } from "../../../domains/field-groups/storage/field-group-type-key";
import type { InputProblem } from "../../../domains/schema/describe/input-places";
import type { SensitiveFieldSource } from "../../../domains/webhooks/sensitive-fields";

type Item = Record<string, unknown>;

const isItem = (value: unknown): value is Item =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** What empties a field of each type in a draft. */
const EMPTIED_BY = {
  group: "an object with null for each of its fields",
  repeater: "[], and the ids of its rows in removeRows",
} as const;

/** The fields `item` has of `fields`: through what only lays fields out, and of its own kind. */
export function* fieldsIn(
  fields: readonly SensitiveFieldSource[],
  item: Item
): Generator<SensitiveFieldSource & { name: string }> {
  for (const field of fields) {
    const { name, fields: inner = [] } = field;
    const isKind = name?.startsWith("#") === true;
    if (name === undefined || name === "") yield* fieldsIn(inner, item);
    else if (!isKind) yield { ...field, name };
    else if (readFieldGroupType(item) === name.slice(1)) {
      yield* fieldsIn(inner, item);
    }
  }
}

/** Tells of each such group and list in `given`, at every depth. */
export function wholeGroups(
  given: unknown,
  fields: readonly SensitiveFieldSource[],
  waits: boolean,
  at = ""
): InputProblem[] {
  if (Array.isArray(given)) {
    return given.flatMap((row, index) =>
      wholeGroups(row, fields, waits, `${at}[${index}]`)
    );
  }
  if (!isItem(given)) return [];
  return [...fieldsIn(fields, given)].flatMap(
    ({ name, type, fields: inner }) => {
      if (!Object.hasOwn(given, name)) return [];
      const value = given[name];
      const path = at === "" ? name : `${at}.${name}`;
      const isKept = type === "group" || type === "repeater";
      if (isKept && waits && value === null) {
        return [
          {
            path,
            code: "NOT_EMPTIED_IN_A_DRAFT",
            message: "This can't be emptied in a draft yet.",
            needs: EMPTIED_BY[type],
          },
        ];
      }
      if (
        type === "group" &&
        isItem(value) &&
        Object.keys(value).length === 0
      ) {
        return [
          {
            path,
            code: "GROUP_SAYS_NOTHING",
            message:
              "{} doesn't say whether what is in this group stays or goes, so nothing is done with it.",
            needs:
              "an object with the fields that change, and null for each that is to be emptied",
          },
        ];
      }
      return wholeGroups(value, inner ?? [], waits, path);
    }
  );
}
