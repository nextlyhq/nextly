/**
 * Makes what is new in some input, the entry or an item of a field group, as its save makes it
 * before the values are judged: with its defaults, and without what the writer may not give it.
 *
 * @module domains/schema/describe/input-made
 */
import { detachData } from "../../../shared/lib/detach";
import type { ValidatableField } from "../../../shared/lib/entry-validation";
import { applyFieldDefaults } from "../../../shared/lib/field-defaults";
import {
  applyFieldWriteAccess,
  fieldWritesRefused,
  getFieldFunctions,
} from "../../../shared/lib/field-level-registry";

import {
  inWriteLanguage,
  writerOf,
  type Entity,
  type JudgedEntity,
  type Judging,
} from "./input-judging";
import { pathOf, type Item, type Steps } from "./input-places";

/** What the save makes of each new entity, and where it leaves out what the writer named. */
export interface MadeEntities {
  readonly values: ReadonlyMap<Entity, Item>;
  readonly refused: readonly Steps[];
}

/** Makes each new entity of the input that was walked. */
export async function madeEntities(judging: Judging): Promise<MadeEntities> {
  const values = new Map<Entity, Item>();
  const refused: Steps[] = [];
  await inWriteLanguage(judging, async () => {
    for (const each of judging.entities) {
      if (!each.isNew) continue;
      const { entity } = each;
      const made = await madeOf(each, judging);
      values.set(entity, made.data);
      for (const place of made.refused) {
        const steps = [...entity.at, ...place];
        // A default that is left out is no refusal: nobody gave it.
        if (judging.named.has(pathOf(steps))) refused.push(steps);
      }
    }
  });
  return { values, refused };
}

/** One new entity's values, and the places in it of what the rules take from it. */
async function madeOf(
  { entity, judged }: JudgedEntity,
  judging: Judging
): Promise<{ data: Item; refused: readonly Steps[] }> {
  const { kind, slug, inline } = entity;
  const rules = {
    ...writerOf(judging),
    kind,
    slug,
    operation: "create" as const,
  };
  const refusedIn = (data: Item) =>
    fieldWritesRefused({ ...rules, data }, () => Promise.resolve("none"));
  const fields = entity.fields as ValidatableField[];
  const functions = getFieldFunctions(kind, slug);
  const data = detachData(judged);
  if (kind === "fieldGroup") {
    const given = await refusedIn(data);
    applyFieldDefaults(data, fields, functions);
    // One held among another's values is stored as it was given: its defaults are only judged.
    const filled = inline ? [] : await refusedIn(data);
    return { data, refused: [...given, ...filled] };
  }
  // A default reads what is given only as far as the writer may give it, by rules that read the
  // defaults too.
  const readable = detachData(judged);
  await applyFieldWriteAccess({ ...rules, data: readable });
  applyFieldDefaults(readable, fields, functions);
  await applyFieldWriteAccess({ ...rules, data: readable });
  applyFieldDefaults(data, fields, functions, readable);
  return { data, refused: await refusedIn(data) };
}
