/**
 * What an entry holds once some input is saved, and what it still needs before it can be
 * published: told ahead of the save from what the save makes of the input.
 *
 * @module domains/schema/describe/input-foreseen
 */
import type { FieldConfig } from "../../../collections/fields/types";
import { getService } from "../../../di/service-access";
import { detachData } from "../../../shared/lib/detach";
import {
  NOT_AN_ENTRY_WRITE,
  validateEntryData,
  type ValidatableField,
} from "../../../shared/lib/entry-validation";
import { readFieldGroupType } from "../../field-groups/storage/field-group-type-key";
import { containedComponentResolver } from "../../versions/tag-component-types";

import { insideOf, type Level } from "./describe-source";
import { fieldsOf, type Entity, type Judging } from "./input-judging";
import type { MadeEntities } from "./input-made";
import { isItem, type Item, type Steps } from "./input-places";

/** An entry as a save of the input leaves it. */
export interface Foreseen {
  /** The fields that are saved, a new entry's defaults among them, that the writer is told of. */
  readonly fields: Item;
  /** The paths of required values that are empty in all of the entry, of the same fields. */
  readonly needed: readonly string[];
}

/** Foresees the entry `data` is saved into; `absent` are the new items its save makes no row of. */
export async function foreseenOf(
  whole: Entity,
  data: Item,
  made: MadeEntities,
  absent: ReadonlySet<Entity>,
  judging: Judging
): Promise<Foreseen> {
  const saved = asMade(whole, data, made, absent, judging);
  const { entry, top } = judging;
  // A Single nobody has saved is read as its defaults, and is made by saving those too.
  const fields =
    entry !== undefined && entry.id === undefined
      ? { ...entry.seen, ...saved }
      : saved;
  const told = new Set(
    (await fieldsOf(top, judging)).map(({ field }) => field.name)
  );
  return {
    fields: Object.fromEntries(
      Object.entries(fields).filter(([name]) => told.has(name))
    ),
    needed: await neededIn({ ...entry?.seen, ...saved }, judging),
  };
}

/** `data` with each new entity in it as its save makes it, without what the writer may not give. */
function asMade(
  whole: Entity,
  data: Item,
  { values, withoutDefault }: MadeEntities,
  absent: ReadonlySet<Entity>,
  { entities }: Judging
): Item {
  const saved = detachData(values.get(whole) ?? data);
  // One that holds others comes after them, and is put in place before them.
  for (const { entity } of [...entities].reverse()) {
    const item = values.get(entity);
    if (entity === whole || item === undefined) continue;
    putAt(saved, entity.at, absent.has(entity) ? undefined : detachData(item));
  }
  for (const steps of withoutDefault) putAt(saved, steps, undefined);
  return saved;
}

/** Puts `value` at `steps` in `item`, or takes away what is there where it is undefined. */
function putAt(item: Item, steps: Steps, value: unknown): void {
  let holder: unknown = item;
  for (const step of steps.slice(0, -1)) holder = stepInto(holder, step);
  const last = steps.at(-1);
  if (Array.isArray(holder) && typeof last === "number") {
    if (value !== undefined) holder[last] = value;
  } else if (isItem(holder) && typeof last === "string") {
    if (value === undefined) delete holder[last];
    else holder[last] = value;
  }
}

/** What `holder` keeps under one step of a path. */
function stepInto(holder: unknown, step: string | number): unknown {
  if (Array.isArray(holder)) {
    return typeof step === "number" ? holder[step] : undefined;
  }
  return isItem(holder) && Object.hasOwn(holder, step)
    ? holder[step]
    : undefined;
}

/** The required values that are empty in `values`, as publishing them is refused for. */
async function neededIn(values: Item, judging: Judging): Promise<string[]> {
  const { top } = judging;
  const groups = getService("fieldGroupDataService");
  const issues = await validateEntryData(
    values,
    top.fields as ValidatableField[],
    {
      mode: "create",
      write: NOT_AN_ENTRY_WRITE,
      // Nothing but what is missing is asked here, and neither of the two says it.
      ownValidators: false,
      typeValidators: false,
      assembledFromStorage: true,
      componentFields: await containedComponentResolver(
        top.fields as FieldConfig[],
        slug => groups.getComponentFields(slug),
        true
      ),
      judgeComponentInstances: true,
      dialect: getService("adapter").dialect,
    }
  );
  const needed: string[] = [];
  for (const { path, code } of issues) {
    if (code !== "REQUIRED") continue;
    if (await isTold(stepsOf(path), values, top, judging)) needed.push(path);
  }
  return [...new Set(needed)];
}

/** The steps a path such as `rows[0].word` is written from. */
const stepsOf = (path: string): Steps =>
  [...path.matchAll(/\[(\d+)\]|([^.[\]]+)/g)].map(([, at, name]) =>
    at === undefined ? (name ?? "") : Number(at)
  );

/** Whether the writer is told of every field on the way to `steps` in `holder`, a value of `level`. */
async function isTold(
  [name, ...beneath]: Steps,
  holder: unknown,
  level: Level,
  judging: Judging
): Promise<boolean> {
  const told = (await fieldsOf(level, judging)).find(
    ({ field }) => field.name === name
  );
  if (told === undefined || name === undefined) return false;
  let value = stepInto(holder, name);
  let rest = beneath;
  while (typeof rest[0] === "number") {
    value = stepInto(value, rest[0]);
    rest = rest.slice(1);
  }
  if (rest.length === 0) return true;
  const inside = insideOf(told);
  if (inside.kind === "nothing") return true;
  if (inside.kind === "level") {
    return isTold(rest, value, inside.level, judging);
  }
  const type = isItem(value) ? readFieldGroupType(value) : undefined;
  const member = type === undefined ? undefined : inside.members.get(type);
  return member !== undefined && isTold(rest, value, member, judging);
}
