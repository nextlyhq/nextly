/**
 * Makes what is new in some input, the entry or an item of a field group, as its save makes it
 * before the values are judged: with its defaults, an entry's address and title among them, and
 * without what the writer may not give it.
 *
 * @module domains/schema/describe/input-made
 */
import type { FieldConfig } from "../../../collections/fields/types";
import { getService } from "../../../di/service-access";
import { detachData } from "../../../shared/lib/detach";
import type { ValidatableField } from "../../../shared/lib/entry-validation";
import { applyFieldDefaults } from "../../../shared/lib/field-defaults";
import {
  applyFieldWriteAccess,
  fieldWritesRefused,
  getFieldFunctions,
} from "../../../shared/lib/field-level-registry";
import { applyInlineCreateRules } from "../../i18n/pipeline/component-field-access";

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
  /** A new entry's own fields that stay without their default, for the writer may not give it. */
  readonly withoutDefault: readonly string[];
}

/** Makes each new entity of the input that was walked. */
export async function madeEntities(judging: Judging): Promise<MadeEntities> {
  const values = new Map<Entity, Item>();
  const refused: Steps[] = [];
  const withoutDefault: string[] = [];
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
        else if (steps.length === 1) withoutDefault.push(String(steps[0]));
      }
    }
  });
  return { values, refused, withoutDefault };
}

/** One new entity's values, and the places in it of what the rules take from it. */
async function madeOf(
  { entity, judged }: JudgedEntity,
  judging: Judging
): Promise<{ data: Item; refused: readonly Steps[] }> {
  const { kind, slug } = entity;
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
  // What is held in a group or a list is made with this, by its own rules.
  const inlineRules = () =>
    applyInlineCreateRules(
      data,
      entity.fields as readonly FieldConfig[],
      writerOf(judging)
    );
  if (kind === "fieldGroup") {
    const given = await refusedIn(data);
    applyFieldDefaults(data, fields, functions);
    const refused = [...given, ...(await refusedIn(data))];
    await inlineRules();
    return { data, refused };
  }
  // A default reads what is given only as far as the writer may give it, by rules that read the
  // defaults too.
  const readable = detachData(judged);
  await applyFieldWriteAccess({ ...rules, data: readable });
  applyFieldDefaults(readable, fields, functions);
  await applyFieldWriteAccess({ ...rules, data: readable });
  applyFieldDefaults(data, fields, functions, readable);
  if (kind === "collection") {
    const { locale } = judging;
    await getService("collectionsHandler").fillSlugAndTitle({
      collectionName: slug,
      data,
      ...(locale === undefined ? {} : { locale }),
    });
  }
  const refused = await refusedIn(data);
  await inlineRules();
  return { data, refused };
}
