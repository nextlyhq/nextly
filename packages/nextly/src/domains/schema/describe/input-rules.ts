/**
 * Asks the field rules of some input that is walked and completed, as the save of it asks them: the
 * entry's own and those of the field groups in it. The walk over the field groups and what a save
 * puts back are the save's own (`componentWritesRefused`, `bodyLeftByRules`).
 *
 * @module domains/schema/describe/input-rules
 */
import {
  registeredWriteLanguagesFor,
  withRuleLanguage,
} from "../../../auth/access/rule-language";
import { withoutEmpty } from "../../../shared/lib/denied-change";
import { detachData } from "../../../shared/lib/detach";
import { fieldWritesRefused } from "../../../shared/lib/field-level-registry";
import {
  bodyLeftByRules,
  componentWritesRefused,
} from "../../i18n/pipeline/component-field-access";
import {
  storedInEachLanguage,
  type TranslatedDocument,
} from "../../i18n/pipeline/document-access";

import {
  problem,
  type EntryChanged,
  type Judging,
  type TakenAway,
} from "./input-judging";
import {
  isItem,
  pathOf,
  placesAround,
  rowId,
  type Item,
  type Steps,
} from "./input-places";

/** Asks field rules, told the language that is written, as the save tells them. */
export const inWriteLanguage = <T>(
  { locale }: Judging,
  ask: () => Promise<T>
): Promise<T> => withRuleLanguage(registeredWriteLanguagesFor(locale), ask);

/** Who the rules are asked about. */
export const writerOf = ({ grants, asked: { caller } }: Judging) => ({
  grants,
  ...(caller === undefined
    ? {}
    : { user: caller.user, authenticatedScope: caller.authenticatedScope }),
});

const documentOf = (
  { source: { kind, slug } }: Judging,
  { id }: EntryChanged
): TranslatedDocument =>
  kind === "single" ? { kind, slug } : { kind, slug, id: id ?? "" };

/**
 * Tells of each field the writer named that they may not change, and of what they may not take
 * away. A field in a group or a row that is given as they read it changes nothing, and is no
 * problem. Answers the paths of the fields.
 */
export async function askTheRules(
  data: Item,
  judging: Judging
): Promise<ReadonlySet<string>> {
  const places = await inWriteLanguage(judging, () =>
    writesRefused(data, judging)
  );
  const refused = new Set(places.map(pathOf));
  for (const [path, { steps }] of judging.named) {
    if (!refused.has(path)) continue;
    // Told of by the refusal of the field it is in, which was named as well.
    const inRefused = steps.some(
      (_, at) => at > 0 && refused.has(pathOf(steps.slice(0, at)))
    );
    if (inRefused) continue;
    const message = "You may not change this field. Leave it out.";
    problem(judging, path, "FIELD_NOT_YOURS_TO_CHANGE", message);
  }
  if (judging.taken.length > 0 && judging.entry !== undefined) {
    await askOfRemovals(data, judging.entry, refused, judging);
  }
  return refused;
}

/**
 * Every place in `data` that holds what the writer may not set, but for what is sent as `shown`,
 * the entry as they read it: null asks of everything.
 */
async function writesRefused(
  data: Item,
  judging: Judging,
  shown: Item | null = judging.entry?.seen ?? null
): Promise<Steps[]> {
  const { source, entry } = judging;
  const writer = writerOf(judging);
  const own = await fieldWritesRefused(
    {
      ...source,
      ...writer,
      data: detachData(data),
      operation: entry === undefined ? "create" : "update",
      ...(entry?.id === undefined ? {} : { id: entry.id }),
      ...(entry === undefined ? {} : { entry: entry.stored }),
    },
    () => Promise.resolve(entry === undefined ? "none" : shown)
  );
  const inItems = await componentWritesRefused(
    source,
    writer,
    {
      data,
      ...(entry === undefined
        ? {}
        : {
            stored: entry.stored,
            storedIn: storedInEachLanguage(documentOf(judging, entry)),
          }),
    },
    () => Promise.resolve(shown)
  );
  return [...own, ...inItems];
}

/**
 * Tells of each thing taken away that holds what the writer may not change: a field the rules
 * refuse them, asked with it in its place and the rest as the change leaves it, or anything else
 * the save puts back, as what an item holds in another language.
 */
async function askOfRemovals(
  data: Item,
  entry: EntryChanged,
  refused: ReadonlySet<string>,
  judging: Judging
): Promise<void> {
  const inPlace = detachData(data);
  const rows = new RowsById();
  const asked = judging.taken.map(each => ({
    each,
    place: pathOf(
      putBack(each, inPlace, takenFrom(entry.stored, each, data, rows))
    ),
  }));
  const [theirs, left] = await inWriteLanguage(judging, async () => [
    await writesRefused(inPlace, judging, null),
    await bodyLeftByRules(
      { ...judging.source, id: entry.id },
      writerOf(judging),
      {
        data,
        stored: entry.stored,
        storedIn: storedInEachLanguage(documentOf(judging, entry)),
      }
    ),
  ]);
  const holdsTheirs = new Set(
    theirs.flatMap(steps => [...placesAround(pathOf(steps))])
  );
  for (const { each, place } of asked) {
    const { at, row } = each;
    const path = pathOf(at);
    if (refused.has(path)) continue;
    const mayGo =
      !holdsTheirs.has(place) && isEmpty(takenFrom(left, each, data, rows));
    if (mayGo) continue;
    if (row === undefined) {
      const message =
        "You may not clear this. Give the parts of it that change.";
      problem(judging, path, "FIELD_NOT_YOURS_TO_CHANGE", message);
    } else {
      const message = `You may not remove the row ${row}. Give it as {"id": "${row}"} to keep it.`;
      problem(judging, path, "ROW_NOT_YOURS_TO_REMOVE", message);
    }
  }
}

/** Puts what was taken away into `data` again, and answers where. */
function putBack({ at, row }: TakenAway, data: Item, taken: unknown): Steps {
  const value = withoutEmpty(taken);
  const holder = at
    .slice(0, -1)
    .reduce<unknown>((held, step) => (held as Item)[step], data) as Item;
  const last = at.at(-1) ?? "";
  if (row === undefined) {
    holder[last] = value;
    return at;
  }
  const rows = holder[last] as unknown[];
  return [...at, rows.push(value) - 1];
}

/** What `held`, a document, has of what `data` takes away; its rows are told by their IDs. */
function takenFrom(
  held: Item,
  { at, row }: TakenAway,
  data: Item,
  rows: RowsById
): unknown {
  let value: unknown = held;
  let given: unknown = data;
  for (const step of at) {
    given = (given as Item | undefined)?.[step];
    if (typeof step === "number") value = rows.find(value, rowId(given));
    // One item that may be of several field groups is held as a list of it.
    else value = (oneOf(value) as Item | undefined)?.[step];
  }
  return row === undefined ? value : rows.find(value, row);
}

/** The rows of lists by their IDs, each list gone over once. */
class RowsById {
  readonly #lists = new Map<unknown, ReadonlyMap<string, unknown>>();

  find(list: unknown, id: string | undefined): unknown {
    if (id === undefined || !Array.isArray(list)) return undefined;
    const known =
      this.#lists.get(list) ??
      new Map(list.map((row: unknown) => [rowId(row) ?? "", row]));
    this.#lists.set(list, known);
    return known.get(id);
  }
}

const oneOf = (value: unknown): unknown =>
  Array.isArray(value) ? value[0] : value;

/** Whether nothing is in `value`, at any depth. */
function isEmpty(value: unknown): boolean {
  if (Array.isArray(value)) return value.every(isEmpty);
  if (isItem(value) && !(value instanceof Date)) {
    return Object.values(value).every(isEmpty);
  }
  return value === null || value === undefined;
}
