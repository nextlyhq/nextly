/**
 * Judges what somebody wants to write into an entry against the fields they are told of
 * (`./describe-source`): every name, every value's shape and every rule on writing a field, all of
 * it before anything is saved and all of it said at once, by its path and with what is needed
 * there, so that one more try can be the right one.
 *
 * It also completes what a save writes whole. A group is given as the parts that change, and a row
 * of a list as its `id` and the parts that change; the rest comes from the entry as the writer
 * reads it. A row left out of its list is a problem, unless its removal is asked for by its `id`.
 *
 * A field the writer isn't told of is answered as one that isn't there. Where completing a group
 * or a row meets one, a hidden field comes along unsaid, since a save would otherwise clear it,
 * and one a rule withholds is kept by the save itself.
 *
 * Nothing is read or written here: the entry is handed in, and the links are handed back.
 *
 * @module domains/schema/describe/judge-input
 * @experimental
 */
import { isRichTextValue } from "@nextlyhq/blocks-engine";

import {
  registeredWriteLanguagesFor,
  withRuleLanguage,
} from "../../../auth/access/rule-language";
import { isVirtualField } from "../../../collections/fields/virtual";
import { detachData } from "../../../shared/lib/detach";
import {
  NOT_AN_ENTRY_WRITE,
  validateEntryData,
  type ValidatableField,
} from "../../../shared/lib/entry-validation";
import { applyFieldDefaults } from "../../../shared/lib/field-defaults";
import {
  applyFieldWriteAccess,
  callerAccessGrants,
  fieldWritesRefused,
  getFieldFunctions,
  type EntityKind,
} from "../../../shared/lib/field-level-registry";
import { isFieldGroupFieldType } from "../../field-groups/storage/field-group-field-type";
import { getFieldType } from "../field-types/field-type-registry";
import {
  relationshipTargetSlug,
  type RelationshipKeyField,
} from "../services/relationship-target-slug";

import {
  described,
  insideOf,
  readableAt,
  type Asked,
  type DescribedField,
  type Inside,
  type Level,
  type Told,
} from "./describe-source";

type Item = Record<string, unknown>;

/** One thing wrong with what was given, and what is needed in its place. */
export interface InputProblem {
  /** Where, as `seo.title` or `rows[0].word`; `removeRows[0]` for a removal that was asked for. */
  readonly path: string;
  readonly code: string;
  readonly message: string;
  /** What to give there, where that can be said. */
  readonly needs?: string;
}

/** A link that was given, to be looked up. */
export interface LinkGiven {
  readonly path: string;
  readonly collection: string;
  readonly id: string;
  readonly needs: string;
}

/** What was given, completed, with the links in it and everything wrong with it. */
export interface JudgedInput {
  readonly data: Item;
  readonly links: readonly LinkGiven[];
  readonly problems: readonly InputProblem[];
}

/** What the entry holds at one place: as the writer reads it, and as it is stored. */
interface Held {
  readonly seen: unknown;
  readonly stored: unknown;
}

const HOLDS_NOTHING: Held = { seen: undefined, stored: undefined };

/** A place in what was given: the names and list positions that lead to it. */
type Steps = readonly (string | number)[];

/** Something the writer named, to be found again in what the field rules leave. */
interface Named {
  /** From the top of what its rules are filed under. */
  readonly steps: Steps;
  /** Whether it is a value of its own, and not one that holds others that are named. */
  readonly whole: boolean;
  readonly needs: string | undefined;
}

/** What the rules of one entity are asked about: the entry, or one item of a field group. */
interface Scope {
  readonly kind: EntityKind;
  readonly slug: string;
  /** Where it stands in what was given. */
  readonly at: Steps;
  readonly fields: readonly unknown[];
  readonly named: Named[];
  /** The levels of it that the save makes, by their paths in it: nothing is stored there yet. */
  readonly made: Map<string, Level>;
  /**
   * Whether it is stored among another's values, in a group or a list there, and so is saved and
   * judged with that one; an item of a field group in a field of its own is saved by itself.
   */
  readonly inline: boolean;
}

interface Place {
  readonly scope: Scope;
  /** From the top of the scope. */
  readonly steps: Steps;
}

/** What is asked of a field once, however many rows give it. */
interface KnownField {
  readonly told: DescribedField;
  readonly needs: string;
  readonly inside: Inside;
}

/** One judgement under way. */
interface Judging {
  readonly asked: Asked;
  /** The writer's grants, looked up once for every rule that asks. */
  readonly grants: ReturnType<typeof callerAccessGrants>;
  readonly top: Level;
  readonly levels: Map<Level, Promise<readonly Told[]>>;
  readonly fields: Map<Told, Promise<KnownField>>;
  readonly entryId: string | undefined;
  readonly locale: string | undefined;
  /** Whether the save keeps the entry a draft, whose required fields wait for publishing. */
  readonly keepsDraft: boolean;
  /** Whether a required field with a value for each language must have one in the language saved. */
  readonly requiresTexts: boolean;
  /** The rows whose removal was asked for, by ID, and those of them that were found. */
  readonly remove: readonly string[];
  readonly removed: Set<string>;
  readonly problems: InputProblem[];
  readonly links: LinkGiven[];
}

/** What an entry has beside its fields, none of which is given with its content. */
const ENTRY_KEYS: Readonly<Record<string, string>> = {
  id: "It is the entry's own.",
  _rev: "The revision is given beside the fields, not among them.",
  status:
    "What is saved here is a draft. Publishing is a step of its own, for a person.",
  createdAt: "The site keeps it.",
  updatedAt: "The site keeps it.",
  firstPublishedAt: "The site keeps it.",
};

/** What a row or an item of a field group has beside its fields. */
const ROW_KEYS: ReadonlySet<string> = new Set([
  "id",
  "_componentType",
  "_order",
  "createdAt",
  "updatedAt",
  "created_at",
  "updated_at",
]);

/** The collection media is linked by, which is no collection of the project's own. */
export const MEDIA = "media";

/** How many names an answer lists. */
const NAMES_SAID = 50;

const isItem = (value: unknown): value is Item =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const rowsOf = (value: unknown): Item[] =>
  Array.isArray(value) ? value.filter(isItem) : [];

const rowId = (row: Item | undefined): string | undefined =>
  typeof row?.id === "string" && row.id !== "" ? row.id : undefined;

/** `steps` as a refusal writes them: `rows[0].word`. */
function pathOf(steps: Steps): string {
  return steps.reduce<string>((path, step) => {
    if (typeof step === "number") return `${path}[${step}]`;
    return path === "" ? step : `${path}.${step}`;
  }, "");
}

const absolute = ({ scope, steps }: Place): string =>
  pathOf([...scope.at, ...steps]);

const beneath = (place: Place, ...steps: Steps): Place => ({
  scope: place.scope,
  steps: [...place.steps, ...steps],
});

/** `names` as a sentence lists them, and that there are more. */
function listed(names: readonly string[]): string {
  const said = names.slice(0, NAMES_SAID).join(", ");
  const more = names.length - NAMES_SAID;
  return more > 0 ? `${said} and ${more} more` : said;
}

/** `one` as what a list of them needs. */
const listOf = (field: DescribedField, one: string): string =>
  field.many ? `a list, each ${one}` : one;

const PLAIN_NEEDS: Readonly<Record<string, string>> = {
  number: "a number",
  checkbox: "true or false",
  date: "a date as text, such as 2026-12-31 or 2026-12-31T09:00:00Z",
  email: "an email address as text",
  json: "any JSON value",
  richText:
    'rich text as it is stored: {"root":{"type":"root","children":[...]}}',
};

/** What `field` takes, in words. */
function needsOf(field: DescribedField): string {
  const { choices, linksTo, holds, accepts, type } = field;
  if (choices !== undefined) {
    const values = listed(choices.map(({ value }) => value));
    return listOf(field, `one of: ${values}`);
  }
  if (type === "relationship" || type === "upload") {
    const targets = linksTo ?? [];
    return listOf(
      field,
      targets.length === 0
        ? "the ID of an entry"
        : `the ID of an entry of ${targets.join(" or ")}`
    );
  }
  if (accepts !== undefined) {
    return listOf(
      field,
      `an object with _componentType, one of: ${listed(accepts)}`
    );
  }
  if (holds !== undefined) {
    return listOf(field, `an object with any of: ${listed(holds)}`);
  }
  return listOf(field, PLAIN_NEEDS[type] ?? "text");
}

function problem(
  judging: Judging,
  path: string,
  code: string,
  message: string,
  needs?: string
): void {
  judging.problems.push({
    path,
    code,
    message,
    ...(needs === undefined ? {} : { needs }),
  });
}

/** The fields of `level` the writer is told of. */
function fieldsOf(
  level: Level,
  { asked, levels }: Judging
): Promise<readonly Told[]> {
  const known = levels.get(level) ?? readableAt(level, asked.readable);
  levels.set(level, known);
  return known;
}

/** What the writer is told of `each`, and what is inside it. */
function knownField(
  each: Told,
  { asked, fields }: Judging
): Promise<KnownField> {
  const known =
    fields.get(each) ??
    described(each, asked).then(told => ({
      told,
      needs: needsOf(told),
      inside: insideOf(each),
    }));
  fields.set(each, known);
  return known;
}

/** What was given under `each`, judged and completed: undefined where it can't be used at all. */
async function judgedValue(
  each: Told,
  given: unknown,
  held: Held,
  place: Place,
  judging: Judging
): Promise<unknown> {
  const { field, stored: definition } = each;
  const path = absolute(place);
  if (isVirtualField(definition as Parameters<typeof isVirtualField>[0])) {
    problem(
      judging,
      path,
      "FIELD_NOT_SET_HERE",
      "This field's value is worked out by the site. Leave it out."
    );
    return undefined;
  }
  // A document of its own, whose parts only its own editor knows how to change.
  if (getFieldType(field.type)?.storage === "json") {
    problem(
      judging,
      path,
      "FIELD_NOT_SET_HERE",
      "This kind of field can't be changed here, only in the admin. Leave it out."
    );
    return undefined;
  }
  const { told, needs, inside } = await knownField(each, judging);
  if (inside.kind !== "nothing") {
    place.scope.named.push({ steps: place.steps, whole: false, needs });
    const levelFor = (item: Item): Level | undefined => {
      if (inside.kind === "level") return inside.level;
      const { _componentType: type } = item;
      return typeof type === "string" ? inside.members.get(type) : undefined;
    };
    const fieldGroup = isFieldGroupFieldType(field.type);
    // Cleared, unless it is a list, whose rows are each named to be removed.
    if (given === null && !told.many) {
      const items = { levelFor, fieldGroup, needs };
      if (!(await mayClear(held, place, judging, items))) {
        problem(
          judging,
          path,
          "FIELD_NOT_YOURS_TO_CHANGE",
          "You may not clear this. Give the parts of it that change."
        );
      }
      return null;
    }
    return told.many
      ? judgedRows(given, held, place, judging, { levelFor, fieldGroup, needs })
      : judgedItem(given, held, place, judging, {
          levelFor,
          fieldGroup,
          needs,
        });
  }
  place.scope.named.push({ steps: place.steps, whole: true, needs });
  if (given === null) return null;
  if (field.type === "richText") {
    if (isRichTextValue(given)) return given;
    problem(judging, path, "INVALID_TYPE", "This isn't rich text.", needs);
    return undefined;
  }
  if (field.type === "relationship" || field.type === "upload") {
    return judgedLinks(definition, field.type, told, given, path, judging);
  }
  return given;
}

/** A link, or a list of them: each an ID, with its collection where the field takes several. */
function judgedLinks(
  definition: unknown,
  type: string,
  told: DescribedField,
  given: unknown,
  path: string,
  judging: Judging
): unknown {
  const several = Array.isArray(
    (definition as RelationshipKeyField).relationTo
  );
  // Where no target is stored, media is what an upload links to.
  const target =
    relationshipTargetSlug(definition as RelationshipKeyField) ??
    (type === "upload" ? MEDIA : "");
  const one = several
    ? `{"relationTo": "<collection>", "value": "<ID>"}, the collection one of: ${listed(told.linksTo ?? [])}`
    : `the ID of an entry of ${told.linksTo?.[0] ?? "the collection it links to"}, as text`;
  const needs = listOf(told, one);
  const linkIn = (
    value: unknown
  ): { collection: string; id: string } | undefined => {
    if (!several) {
      return typeof value === "string" && value !== ""
        ? { collection: target, id: value }
        : undefined;
    }
    if (!isItem(value)) return undefined;
    const { relationTo: collection, value: id } = value;
    return typeof collection === "string" &&
      (told.linksTo ?? []).includes(collection) &&
      typeof id === "string" &&
      id !== ""
      ? { collection, id }
      : undefined;
  };
  if (Array.isArray(given) !== (told.many === true)) {
    problem(
      judging,
      path,
      "INVALID_TYPE",
      told.many
        ? "This field takes a list."
        : "This field takes one, not a list.",
      needs
    );
    return undefined;
  }
  const values: unknown[] = Array.isArray(given) ? given : [given];
  values.forEach((value, at) => {
    const where = Array.isArray(given) ? `${path}[${at}]` : path;
    const link = linkIn(value);
    if (link === undefined) {
      problem(judging, where, "INVALID_TYPE", "This isn't a link.", one);
      return;
    }
    judging.links.push({ path: where, ...link, needs: one });
  });
  return given;
}

/** How the items of a container are judged. */
interface Items {
  /** The fields an item has, by what it says it is. */
  readonly levelFor: (item: Item) => Level | undefined;
  /** Its items are a field group's, which has rules of its own. */
  readonly fieldGroup: boolean;
  readonly needs: string;
}

/** The definition of a field that holds a list, as far as telling one takes. */
const holdsList = (field: unknown): field is { name: string } =>
  isItem(field) &&
  typeof field.name === "string" &&
  (field.type === "chips" || field.hasMany === true);

/** Whether `seen` gives a list of its own as text, which is no list a save takes back. */
const givesAListAsText = (level: Level, seen: Item | undefined): boolean =>
  level.fields.some(
    field => holdsList(field) && typeof seen?.[field.name] === "string"
  );

/** One group, or one item of a list, over what the entry holds of it. */
async function judgedItem(
  given: unknown,
  held: Held,
  place: Place,
  judging: Judging,
  items: Items
): Promise<unknown> {
  const path = absolute(place);
  if (!isItem(given)) {
    const message = "This takes an object with its fields by name.";
    problem(judging, path, "INVALID_TYPE", message, items.needs);
    return undefined;
  }
  const seen = isItem(held.seen) ? held.seen : undefined;
  const typed = { _componentType: seen?._componentType, ...given };
  const level = items.levelFor(typed);
  if (
    level === undefined ||
    (seen?._componentType !== undefined &&
      typed._componentType !== seen._componentType)
  ) {
    problem(
      judging,
      `${path}._componentType`,
      "INVALID_OPTION",
      seen === undefined
        ? "This doesn't say which field group the item is."
        : "An item keeps its field group. Remove it and add another to change that.",
      seen === undefined ? items.needs : undefined
    );
    return undefined;
  }
  const slug = level.within?.component;
  if (!items.fieldGroup || slug === undefined) {
    return judgedLevel(level, given, held, place, judging);
  }
  if (givesAListAsText(level, seen)) {
    problem(
      judging,
      path,
      "FIELD_NOT_SET_HERE",
      "This holds a list that can't be saved from here, so none of it can be changed here."
    );
    return undefined;
  }
  const scope: Scope = {
    kind: "fieldGroup",
    slug,
    at: [...place.scope.at, ...place.steps],
    fields: level.fields,
    named: [],
    made: new Map(),
    inline:
      place.scope.inline ||
      place.steps.filter(step => typeof step === "string").length > 1,
  };
  const judged = await judgedLevel(
    level,
    given,
    held,
    { scope, steps: [] },
    judging
  );
  await askTheRules(scope, judged, held, judging);
  return judged;
}

/** A list, whose rows are told apart by their IDs: none is lost that wasn't named. */
async function judgedRows(
  given: unknown,
  held: Held,
  place: Place,
  judging: Judging,
  items: Items
): Promise<unknown> {
  const path = absolute(place);
  if (given !== null && !Array.isArray(given)) {
    problem(
      judging,
      path,
      "INVALID_TYPE",
      "This field takes a list.",
      items.needs
    );
    return undefined;
  }
  const seen = rowsOf(held.seen);
  if (seen.some(row => rowId(row) === undefined)) {
    problem(
      judging,
      path,
      "FIELD_NOT_SET_HERE",
      "The rows of this list have no IDs to tell them apart, so it can only be changed in the admin."
    );
    return undefined;
  }
  const seenById = new Map(seen.map(row => [rowId(row), row]));
  const storedById = new Map(rowsOf(held.stored).map(row => [rowId(row), row]));
  const kept = new Set<string>();
  const rows: unknown[] = [];
  for (const [at, row] of ((given ?? []) as unknown[]).entries()) {
    const where = beneath(place, at);
    const id = isItem(row) ? row.id : undefined;
    const known = typeof id === "string" ? seenById.get(id) : undefined;
    if (id !== undefined && (known === undefined || kept.has(id as string))) {
      problem(
        judging,
        `${absolute(where)}.id`,
        "UNKNOWN_ROW",
        known === undefined
          ? "This list has no row with this ID. Leave the ID out for a new row."
          : "This row is given twice."
      );
      rows.push(row);
      continue;
    }
    if (known !== undefined) kept.add(id as string);
    rows.push(
      await judgedItem(
        row,
        known === undefined
          ? HOLDS_NOTHING
          : { seen: known, stored: storedById.get(id as string) },
        where,
        judging,
        items
      )
    );
  }
  const leftOut: string[] = [];
  for (const [id, row] of seenById) {
    if (id === undefined) continue;
    if (!judging.remove.includes(id)) {
      if (!kept.has(id)) leftOut.push(id);
      continue;
    }
    judging.removed.add(id);
    if (kept.has(id)) {
      const message = `The row ${id} is given, and its removal is asked for. Do one of the two.`;
      problem(judging, path, "ROW_KEPT_AND_REMOVED", message);
      continue;
    }
    const whole = { seen: row, stored: storedById.get(id) ?? row };
    if (!(await mayClear(whole, beneath(place, 0), judging, items))) {
      problem(
        judging,
        path,
        "ROW_NOT_YOURS_TO_REMOVE",
        `You may not remove the row ${id}. Give it as {"id": "${id}"} to keep it.`
      );
    }
  }
  if (leftOut.length > 0) {
    problem(
      judging,
      path,
      "ROWS_LEFT_OUT",
      `These rows are in the list and were not given: ${listed(leftOut)}.`,
      'Give each as {"id": "<its ID>"} to keep it as it is, or ask for its removal by its ID.'
    );
  }
  return rows;
}

/** The fields given on one level, over what the entry holds there. */
async function judgedLevel(
  level: Level,
  given: Item,
  held: Held,
  place: Place,
  judging: Judging
): Promise<Item> {
  const top = place.scope.kind !== "fieldGroup" && place.steps.length === 0;
  const seen = isItem(held.seen) ? held.seen : undefined;
  const stored = isItem(held.stored) ? held.stored : undefined;
  const fields = await fieldsOf(level, judging);
  // An entry's own fields are saved one by one; what is inside one of them is saved whole.
  const judged: Item = top ? {} : { ...seen };
  if (seen === undefined) place.scope.made.set(pathOf(place.steps), level);
  for (const [name, value] of Object.entries(given)) {
    const each = fields.find(({ field }) => field.name === name);
    if (each !== undefined) {
      const result = await judgedValue(
        each,
        value,
        { seen: seen?.[name], stored: stored?.[name] },
        beneath(place, name),
        judging
      );
      if (result !== undefined) judged[name] = result;
      continue;
    }
    if (!top && ROW_KEYS.has(name)) {
      // Only an item of a field group says which one it is.
      const item = place.scope.kind === "fieldGroup" && !place.steps.length;
      if (item && name === "_componentType") judged[name] = value;
      else if (value !== seen?.[name]) {
        problem(
          judging,
          absolute(beneath(place, name)),
          "FIELD_NOT_SET_HERE",
          "The site keeps it. Leave it out."
        );
      }
      continue;
    }
    const own = top && Object.hasOwn(ENTRY_KEYS, name);
    problem(
      judging,
      absolute(beneath(place, name)),
      own ? "FIELD_NOT_SET_HERE" : "UNKNOWN_FIELD",
      own
        ? `${ENTRY_KEYS[name]} Leave it out.`
        : "There is no field of this name that you can use here.",
      own
        ? undefined
        : `One of: ${listed(fields.map(({ field }) => field.name))}`
    );
  }
  return judged;
}

/** What the field rules of an entity are asked with: a copy of `data`, which they take from. */
function ruled(
  { kind, slug }: Pick<Scope, "kind" | "slug">,
  data: Item,
  stored: unknown,
  operation: "create" | "update",
  { entryId, grants, asked: { caller } }: Judging
) {
  const top = kind !== "fieldGroup";
  return {
    kind,
    slug,
    data: detachData(data),
    operation,
    grants,
    ...(caller === undefined
      ? {}
      : {
          user: caller.user,
          authenticatedScope: caller.authenticatedScope,
        }),
    ...(top && entryId !== undefined ? { id: entryId } : {}),
    ...(isItem(stored) ? { entry: stored } : {}),
    ...(top ? {} : { entryWrittenWhole: true }),
  };
}

/** Asks field rules, told the language that is written, as the save tells them. */
const inWriteLanguage = <T>(
  { locale }: Judging,
  ask: () => Promise<T>
): Promise<T> => withRuleLanguage(registeredWriteLanguagesFor(locale), ask);

/** `data` as the rules of an entity leave it for the writer: without what they may not write. */
async function leftByTheRules(
  scope: Pick<Scope, "kind" | "slug">,
  data: Item,
  stored: unknown,
  judging: Judging
): Promise<Item> {
  // What is taken away is judged as the save judges it, by the rules of a change.
  const write = ruled(scope, data, stored, "update", judging);
  await inWriteLanguage(judging, () => applyFieldWriteAccess(write));
  return write.data;
}

/** Whether `left` still has everything `value` has, at any depth. */
function hasAllOf(left: unknown, value: unknown): boolean {
  if (typeof value !== "object" || value === null) return true;
  if (typeof left !== "object" || left === null) return false;
  return Object.entries(value).every(
    ([name, inner]) =>
      Object.hasOwn(left, name) && hasAllOf((left as Item)[name], inner)
  );
}

/** `value` where `steps` lead, and nothing else: a list on the way holds the one row. */
const alone = (steps: Steps, value: unknown): Item =>
  steps.reduceRight<unknown>(
    (inner, step) => (typeof step === "number" ? [inner] : { [step]: inner }),
    value
  ) as Item;

/**
 * Whether the writer may take away all of what is held at `place`, a group or a row: not where it
 * holds something they may not change.
 */
async function mayClear(
  { stored }: Held,
  place: Place,
  judging: Judging,
  items: Items
): Promise<boolean> {
  if (!isItem(stored)) return true;
  const slug = items.fieldGroup
    ? items.levelFor(stored)?.within?.component
    : undefined;
  if (slug !== undefined) {
    const scope = { kind: "fieldGroup" as const, slug };
    return hasAllOf(
      await leftByTheRules(scope, stored, stored, judging),
      stored
    );
  }
  const only = alone(place.steps, stored);
  return hasAllOf(
    await leftByTheRules(place.scope, only, undefined, judging),
    only
  );
}

/**
 * What the rules of `scope` say of `judged`, asked as a save asks them: which fields the writer may
 * change, and what a value must be. A field in a group or a row that is given as the writer reads
 * it changes nothing, and is no problem. Told of what the writer named alone; anything else came
 * from the entry, and is the save's to judge.
 */
async function askTheRules(
  scope: Scope,
  judged: Item,
  { seen, stored }: Held,
  judging: Judging
): Promise<void> {
  // An entry, or an item of a field group, that is not stored yet is made by the save.
  const operation = isItem(seen) ? "update" : "create";
  const places = await inWriteLanguage(judging, () =>
    fieldWritesRefused(ruled(scope, judged, stored, operation, judging), () =>
      Promise.resolve(isItem(seen) ? seen : "none")
    )
  );
  const refused = new Set(places.map(pathOf));
  for (const { steps } of scope.named) {
    if (!refused.has(pathOf(steps))) continue;
    // Told of by the refusal of the field it is in, which was named as well.
    if (
      steps.some((_, at) => at > 0 && refused.has(pathOf(steps.slice(0, at))))
    )
      continue;
    problem(
      judging,
      pathOf([...scope.at, ...steps]),
      "FIELD_NOT_YOURS_TO_CHANGE",
      "You may not change this field. Leave it out."
    );
  }
  const fields = scope.fields as ValidatableField[];
  const whole = detachData(judged);
  if (operation === "create") {
    applyFieldDefaults(
      whole,
      fields,
      getFieldFunctions(scope.kind, scope.slug)
    );
  }
  // A draft's required fields wait for publishing, those of an item saved by itself never do. A
  // field's own `validate` is run by the save alone, once.
  const texts = scope.kind === "fieldGroup" ? [] : await textsOf(judging);
  const issues = await validateEntryData(whole, fields, {
    mode: operation,
    draft: (scope.kind !== "fieldGroup" || scope.inline) && judging.keepsDraft,
    localizedFieldNames: new Set(texts),
    enforceLocalizedRequired: judging.requiresTexts,
    write: NOT_AN_ENTRY_WRITE,
  });
  const byPath = new Map(scope.named.map(each => [pathOf(each.steps), each]));
  for (const issue of issues) {
    const named = namedAt(byPath, issue.path);
    if (named === undefined) {
      await tellMissing(scope, issue, judging);
      continue;
    }
    problem(
      judging,
      pathOf([...scope.at, issue.path]),
      issue.code,
      judging.asked.tellable(issue.message)
        ? issue.message
        : "This value can't be used.",
      named.needs
    );
  }
}

/** The entry's own fields that have a value for each language. */
async function textsOf(judging: Judging): Promise<string[]> {
  const fields = await fieldsOf(judging.top, judging);
  return fields.flatMap(({ field, translated }) =>
    translated ? [field.name] : []
  );
}

/**
 * Tells of a required field that was not given where the save makes what holds it: the entry, a
 * row, an item. Anything else nobody named came from the entry. One the writer isn't told of is
 * told as the save tells it, without its name.
 */
async function tellMissing(
  scope: Scope,
  { path, code, message }: { path: string; code: string; message: string },
  judging: Judging
): Promise<void> {
  const [, holder = "", name = path] = /^(.*)\.([^.[\]]+)$/.exec(path) ?? [];
  const level = scope.made.get(holder);
  if (code !== "REQUIRED" || level === undefined) return;
  // The site makes the address of an entry from its title.
  if (scope.kind !== "fieldGroup" && path === "slug") return;
  const each = (await fieldsOf(level, judging)).find(
    ({ field }) => field.name === name
  );
  const at = pathOf(scope.at);
  const under = (inner: string) =>
    at === "" || inner === "" ? at + inner : `${at}.${inner}`;
  if (each === undefined) {
    problem(
      judging,
      under(holder),
      code,
      "This needs a value in a field that you can't see, so it can't be saved from here."
    );
    return;
  }
  const { needs } = await knownField(each, judging);
  const tellable = judging.asked.tellable(message);
  problem(
    judging,
    under(path),
    code,
    tellable ? message : "This field needs a value.",
    needs
  );
}

/** What the writer named at `path`, or the value that holds it in a list of its own. */
function namedAt(
  byPath: ReadonlyMap<string, Named>,
  path: string
): Named | undefined {
  const own = byPath.get(path);
  if (own !== undefined) return own;
  for (
    let at = path.lastIndexOf("[");
    at > 0;
    at = path.lastIndexOf("[", at - 1)
  ) {
    const holder = byPath.get(path.slice(0, at));
    if (holder?.whole === true) return holder;
  }
  return undefined;
}

/** What there is to judge. */
export interface InputToJudge {
  readonly kind: "collection" | "single";
  readonly slug: string;
  readonly top: Level;
  readonly asked: Asked;
  readonly given: Item;
  /** The language the change is made in, where one was named. */
  readonly locale: string | undefined;
  /** The IDs of rows whose removal is asked for. */
  readonly removeRows: readonly string[];
  /** Whether the save keeps the entry a draft. */
  readonly keepsDraft: boolean;
  /** Whether the language saved is the site's own, or the site has one alone. */
  readonly inOwnLanguage: boolean;
  /** The entry that is changed, in the language it is changed in; absent for a new one. */
  readonly entry?: {
    readonly id: string | undefined;
    /** As the writer reads it, hidden fields among it and nothing from another language. */
    readonly seen: Item;
    /** As it is stored, for the rules that ask about it. */
    readonly stored: Item;
  };
}

/** Judges and completes what was given for one entry or Single. */
export async function judgeInput(input: InputToJudge): Promise<JudgedInput> {
  const { kind, slug, top, asked, given, entry } = input;
  const judging: Judging = {
    asked,
    grants: callerAccessGrants(
      asked.caller?.user,
      asked.caller?.authenticatedScope
    ),
    levels: new Map(),
    fields: new Map(),
    top,
    keepsDraft: input.keepsDraft,
    requiresTexts: input.inOwnLanguage,
    entryId: entry?.id,
    locale: input.locale,
    remove: input.removeRows,
    removed: new Set(),
    problems: [],
    links: [],
  };
  const scope: Scope = {
    kind,
    slug,
    at: [],
    fields: top.fields,
    named: [],
    made: new Map(),
    inline: false,
  };
  const held = entry ?? HOLDS_NOTHING;
  const data = await judgedLevel(
    top,
    given,
    held,
    { scope, steps: [] },
    judging
  );
  await askTheRules(scope, data, held, judging);
  for (const [at, id] of judging.remove.entries()) {
    if (judging.removed.has(id)) continue;
    problem(
      judging,
      `removeRows[${at}]`,
      "UNKNOWN_ROW",
      `No list that was given has a row with the ID ${id} to remove. Give the list too, with the rows it keeps.`
    );
  }
  return { data, links: judging.links, problems: judging.problems };
}
