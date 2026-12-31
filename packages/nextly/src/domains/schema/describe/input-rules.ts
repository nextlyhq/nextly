/**
 * Asks the field rules of some input that is walked and completed, as the save of it asks them: the
 * entry's own and those of the field groups in it. The walk over the field groups and what a save
 * puts back are the save's own (`componentWritesRefused`, `bodyLeftByRules`).
 *
 * @module domains/schema/describe/input-rules
 */
import {
  sameStoredValue,
  withoutEmpty,
} from "../../../shared/lib/denied-change";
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
  inWriteLanguage,
  problem,
  writerOf,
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

const documentOf = (
  { source: { kind, slug } }: Judging,
  { id }: EntryChanged
): TranslatedDocument =>
  kind === "single" ? { kind, slug } : { kind, slug, id: id ?? "" };

/** What the rules make of some input. */
export interface AskedOfRules {
  /** The paths of what the writer may not change. */
  readonly refused: ReadonlySet<string>;
  /** A change as its save leaves it, with what is put back; none for a new entry. */
  readonly left: Item | undefined;
}

/**
 * Tells of each field the writer named that they may not change, and of what they may not take
 * away. A field in a group or a row that is given as they read it changes nothing, and is no
 * problem. `inNew` is what the rules take from what the save makes.
 */
export async function askTheRules(
  data: Item,
  inNew: readonly Steps[],
  judging: Judging
): Promise<AskedOfRules> {
  const { entry } = judging;
  const places = await inWriteLanguage(judging, () =>
    writesRefused(data, judging)
  );
  const refused = new Set([...places, ...inNew].map(pathOf));
  const left = entry && (await leftOf(data, entry, judging));
  if (left !== undefined) addReplaced(data, left, refused, judging);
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
  if (entry && left && judging.taken.length > 0) {
    await askOfRemovals(data, left, entry, refused, judging);
  }
  return { refused, left };
}

/** The change as the save's own pass over the rules leaves it. */
const leftOf = (
  data: Item,
  entry: EntryChanged,
  judging: Judging
): Promise<Item> =>
  inWriteLanguage(judging, () =>
    bodyLeftByRules({ ...judging.source, id: entry.id }, writerOf(judging), {
      data,
      stored: entry.stored,
      storedIn: storedInEachLanguage(documentOf(judging, entry)),
      live: entry.live,
    })
  );

/** Adds to `refused` each value the writer named that isn't in `left`, where another stands. */
function addReplaced(
  data: Item,
  left: Item,
  refused: Set<string>,
  { named }: Judging
): void {
  const rows = new RowsById();
  for (const [path, { steps, whole }] of named) {
    if (!whole || refused.has(path)) continue;
    const given = valueAt(data, steps);
    const row = steps.findLastIndex(step => typeof step === "number");
    // A new row has no ID to be found by, and nothing stands in its place.
    const isNew =
      row >= 0 && rowId(valueAt(data, steps.slice(0, row + 1))) === undefined;
    if (given === undefined || isNew) continue;
    const kept = takenFrom(left, { at: steps }, data, rows);
    // As the save compares them: what is put back may be a date where its text was given.
    if (!sameStoredValue(kept, given)) refused.add(path);
  }
}

/** What stands in `data` at `steps`. */
const valueAt = (data: Item, steps: Steps): unknown =>
  steps.reduce<unknown>(
    (held, step) => (held as Item | undefined)?.[step],
    data
  );

/**
 * Every place in `data` that holds what the writer may not set, but for what is sent as `shown`,
 * the entry as they read it: null asks of everything. A new entry's own fields are asked where it
 * is made (`madeEntities`), since its rules read its defaults.
 */
async function writesRefused(
  data: Item,
  judging: Judging,
  shown: Item | null = judging.entry?.seen ?? null
): Promise<Steps[]> {
  const { source, entry } = judging;
  const writer = writerOf(judging);
  const own =
    entry === undefined
      ? []
      : await fieldWritesRefused(
          {
            ...source,
            ...writer,
            data: detachData(data),
            operation: "update",
            ...(entry.id === undefined ? {} : { id: entry.id }),
            entry: entry.stored,
          },
          () => Promise.resolve(shown)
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
  left: Item,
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
  const theirs = await inWriteLanguage(judging, () =>
    writesRefused(inPlace, judging, null)
  );
  // What stands in the place itself is there for the fields in it: its own rule has been asked of
  // the change, which takes it away.
  const holdsTheirs = new Set(
    theirs.flatMap(steps => [...placesAround(pathOf(steps))].slice(1))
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
export function takenFrom(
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
export class RowsById {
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
