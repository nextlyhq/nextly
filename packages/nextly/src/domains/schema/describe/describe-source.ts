/**
 * What a collection or a Single is made of, as one caller may know it: its
 * fields with what each holds, whether it keeps drafts, and its languages. For
 * someone who is about to filter, read or write it and doesn't see its schema,
 * such as a coding agent.
 *
 * Which fields are told of is `fieldsReadableBy`'s answer, taken a level at a
 * time with the walk every reader of fields uses; nothing here judges a field.
 * What is kept from the caller is kept whole:
 *
 * - a hidden field and a password are told to nobody;
 * - a field the caller may not read on every entry is left out, and so is each
 *   text that names one: a label, a help text or a choice that says the name
 *   or the label of a field left out, or the name of a collection or a Single
 *   the caller may not read;
 * - a link's targets are those the caller may read;
 * - a default value and a condition are never told: either can name a field, and
 *   neither says what a field takes.
 *
 * Nothing says that something was left out of one answer. Whoever shows the
 * answer says so of every one ({@link MAY_LEAVE_OUT}).
 *
 * @module domains/schema/describe/describe-source
 * @experimental
 */
import { z } from "zod";

import { readableContent } from "../../../auth/readable-content";
import { getService } from "../../../di/service-access";
import {
  FIELD_BUT_ITS_OPTIONS,
  readableFieldsOf,
  type ComponentLevel,
  type FieldReadable,
  type ReadableField,
} from "../../../runtime/routing/binding-field-shapes";
import type { SourceEntity } from "../../../runtime/routing/declared-fields";
import {
  fieldsReadableBy,
  inReadLanguage,
  readsAny,
  type FieldsCaller,
} from "../../../runtime/routing/visitor-fields";
import { registeredContentSnapshot } from "../../../services/lib/registered-content-slugs";
import { addressableFields } from "../../../shared/addressable-fields";
import {
  extractFieldGroupReferences,
  fieldGroupSlugList,
  isFieldGroupFieldType,
} from "../../field-groups/storage/field-group-field-type";
import { isListField } from "../../versions/diff/field-cardinality";
import { schemaDraftSplit } from "../../versions/draft-split-eligibility";
import { componentTypeSegment } from "../../webhooks/expand-component-fields";
import { relationHoldsReferenceList } from "../field-rules";
import {
  relationshipTargetSlug,
  type RelationshipKeyField,
} from "../services/relationship-target-slug";

import {
  translatedInDocument,
  translatedInField,
  translatedInMember,
  type TranslatedInside,
} from "./translated-inside";

/** What every answer made of a description says, whatever was left out of it. */
export const MAY_LEAVE_OUT =
  "A field, or a part of one, may be missing here because it is hidden or because you may not read it.";

/** One value a field takes, with the words it is shown by where they differ. */
export interface DescribedChoice {
  readonly value: string;
  readonly label?: string;
}

/** One field, as far as the caller may know it. A mark that isn't so is left out. */
export interface DescribedField {
  readonly name: string;
  readonly type: string;
  /** What the admin calls it, where it was given a label. */
  readonly label?: string;
  /** The help text beneath it in the admin, as its author wrote it. */
  readonly help?: string;
  readonly required?: true;
  /** It holds a list of values. */
  readonly many?: true;
  /** It is rich text, read and written as Markdown. */
  readonly markdown?: true;
  /** It has a value for each language. */
  readonly translated?: true;
  readonly choices?: readonly DescribedChoice[];
  /** The collections it links to. */
  readonly linksTo?: readonly string[];
  /** The names of the fields inside it, each found by its path (`seo.title`). */
  readonly holds?: readonly string[];
  /** The field groups an item of it may be, each opened by its path (`zone.quote`). */
  readonly accepts?: readonly string[];
}

/** A collection or a Single, as far as the caller may know it. */
export interface DescribedSource {
  readonly kind: "collection" | "single";
  readonly slug: string;
  readonly label?: string;
  /** Its entries are draft or published. */
  readonly publishes: boolean;
  /** A change of a published entry is kept as a draft until it is published. */
  readonly keepsDrafts: boolean;
  /** The languages its content is in, the first one its own; none where it has one language. */
  readonly languages: readonly string[];
  /** The names every entry has beside its fields. */
  readonly system: readonly string[];
  /** The field asked about, where one was. */
  readonly field?: string;
  /** The field asked about holds no others, so `fields` is that field itself. */
  readonly itself?: true;
  /** Its fields, or those of the field asked about, or that field alone where it holds none. */
  readonly fields: readonly DescribedField[];
}

/**
 * What a stored definition says beside what its reader parsed, as far as a
 * description needs it. A part that is not what it should be is left out, and
 * never the parts beside it.
 */
const EXTRAS = z.object({
  label: z.string().optional().catch(undefined),
  required: z.boolean().optional().catch(undefined),
  options: z.unknown().optional(),
  admin: z
    .object({ description: z.string().optional().catch(undefined) })
    .optional()
    .catch(undefined),
});

const CHOICE = z.union([
  z.string().transform(value => ({ value, label: undefined })),
  z.object({
    value: z.string(),
    label: z.string().optional().catch(undefined),
  }),
]);

/** One level of fields: the source's own, a container's, or a field group's. */
export interface Level {
  readonly fields: readonly unknown[];
  readonly path: readonly string[];
  readonly within: ComponentLevel | undefined;
  /** What of it has a value for each language. */
  readonly translates: TranslatedInside;
}

/** A field the caller may read, and what of it has a value for each language. */
export interface Told extends ReadableField {
  /** The field itself has. */
  readonly translated: boolean;
  /** What is inside it has. */
  readonly translates: TranslatedInside;
}

/**
 * What is inside a field: nothing, one level, or a level for each field group an item may be.
 * `itemsSay` is the field group each item has to say it is, where the field offers its field groups
 * by a list that has this one alone.
 */
export type Inside =
  | { readonly kind: "nothing" }
  | {
      readonly kind: "level";
      readonly level: Level;
      readonly itemsSay?: string;
    }
  | { readonly kind: "zone"; readonly members: ReadonlyMap<string, Level> };

const NOTHING: Inside = { kind: "nothing" };

/** The types that keep their fields' values in their own. */
const CONTAINERS: ReadonlySet<string> = new Set(["group", "repeater"]);

/**
 * What is inside `readable`. A field group's fields are judged by its own
 * rules, from its top level; a group's and a repeater's by those of what they
 * are in. Where an item may be one of several field groups, each one's fields
 * stand under its name, as the expansion of the definitions tags them.
 */
export function insideOf(told: Told): Inside {
  const { field, stored, path, within, translates } = told;
  const fields = field.fields;
  if (fields === undefined) return NOTHING;
  if (CONTAINERS.has(field.type)) {
    return { kind: "level", level: { fields, path, within, translates } };
  }
  if (!isFieldGroupFieldType(field.type)) return NOTHING;
  const slugs = [...new Set(fieldGroupSlugList(stored))];
  const [only] = slugs;
  if (only === undefined) return NOTHING;
  const levelOf = (
    slug: string,
    inner: readonly unknown[],
    at: readonly string[]
  ): Level => ({
    fields: inner,
    path: at,
    within: { component: slug, path: [] },
    translates: translatedInMember(translates, slug),
  });
  if (slugs.length === 1) {
    const { many } = extractFieldGroupReferences(stored);
    return {
      kind: "level",
      level: levelOf(only, fields, path),
      ...(many === undefined ? {} : { itemsSay: only }),
    };
  }
  const members = new Map<string, Level>();
  for (const slug of slugs) {
    const segment = componentTypeSegment(slug);
    const tagged = addressableFields(fields).find(
      each => "name" in each && each.name === segment
    ) as { fields?: unknown } | undefined;
    members.set(
      slug,
      levelOf(slug, Array.isArray(tagged?.fields) ? tagged.fields : [], [
        ...path,
        segment,
      ])
    );
  }
  return { kind: "zone", members };
}

/** The fields of `level` the caller may read. */
export async function readableAt(
  level: Level,
  readable: FieldReadable
): Promise<Told[]> {
  const found: Told[] = [];
  const { fields, path, within, translates } = level;
  for await (const each of readableFieldsOf(
    fields,
    readable,
    path,
    within,
    FIELD_BUT_ITS_OPTIONS
  )) {
    const { name } = each.field;
    found.push({
      ...each,
      translated: translates.texts.includes(name),
      translates: translatedInField(translates, name),
    });
  }
  return found;
}

/** The levels inside `inside`. */
function levelsOf(inside: Inside): readonly Level[] {
  if (inside.kind === "nothing") return [];
  return inside.kind === "level"
    ? [inside.level]
    : [...inside.members.values()];
}

/** `name` as it is written, and as the admin words it where it has no label. */
function spellingsOf(field: { name?: unknown; label?: unknown }): string[] {
  const { name, label } = field;
  const spelled = typeof name === "string" && name !== "" ? [name] : [];
  // "staffNote" reads as "staff note" in a sentence.
  const words = spelled.map(each =>
    each
      .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
      .replace(/[_-]+/g, " ")
      .trim()
  );
  return [
    ...spelled,
    ...words,
    ...(typeof label === "string" && label.trim() !== "" ? [label.trim()] : []),
  ];
}

/** Every declared field beneath `fields`, at any depth, a field group's own among them. */
function* declaredBeneath(
  fields: readonly unknown[]
): Generator<Record<string, unknown>> {
  for (const field of fields) {
    if (typeof field !== "object" || field === null) continue;
    yield field as Record<string, unknown>;
    const { fields: inner } = field as { fields?: unknown };
    if (Array.isArray(inner)) yield* declaredBeneath(inner as unknown[]);
  }
}

/** Every field the caller may read, at any depth. */
async function everyReadable(
  level: Level,
  readable: FieldReadable
): Promise<Told[]> {
  const found = await readableAt(level, readable);
  const beneath: Told[] = [];
  for (const each of found) {
    for (const inner of levelsOf(insideOf(each))) {
      beneath.push(...(await everyReadable(inner, readable)));
    }
  }
  return [...found, ...beneath];
}

/** `text` as part of a pattern that matches it literally. */
const literally = (text: string): string =>
  text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Whether a text says a name kept from the caller: one of `kept`, as words of
 * its own, whatever their case. A name the caller knows from a field they may
 * read tells them nothing, so it is not among them.
 */
function namesNothingKept(
  kept: Iterable<string>,
  known: ReadonlySet<string>
): (text: string) => boolean {
  const names = [...new Set([...kept].map(name => name.toLowerCase()))].filter(
    name => !known.has(name)
  );
  if (names.length === 0) return () => true;
  const pattern = new RegExp(
    `(?<![\\p{L}\\p{N}_])(?:${names.map(literally).join("|")})(?![\\p{L}\\p{N}_])`,
    "iu"
  );
  return text => !pattern.test(text);
}

/** The texts of a definition the caller may be told: those that name nothing kept from them. */
type Tellable = (text: string) => boolean;

/** The collections a stored field links to, by its `relationTo` or by its options. */
function targetSlugsOf(field: RelationshipKeyField): string[] {
  const { relationTo } = field;
  const only = relationshipTargetSlug(field);
  const named: unknown[] = Array.isArray(relationTo) ? relationTo : [only];
  return named.filter(
    (slug): slug is string => typeof slug === "string" && slug !== ""
  );
}

/** The collections and Singles `fields` link to, at any depth. */
const linkedFrom = (fields: readonly unknown[]): string[] =>
  [...declaredBeneath(fields)].flatMap(targetSlugsOf);

/** The names of collections and Singles, by whether the caller may read them. */
interface SourceNames {
  readonly open: ReadonlySet<string>;
  readonly kept: readonly string[];
}

/**
 * Every collection and Single a text of `top` could name, sorted by whether the
 * caller may read it; undefined where the site can't say which it has.
 *
 * Not the registry's alone. One whose table could not be made, or that waits
 * for a migration, stands in the configuration and may be in no registry, and
 * a link may name one that is in neither; its name is as much kept from the
 * caller as any other. Those are judged as a link's target is.
 */
async function sourceNames(
  top: Level,
  caller: FieldsCaller | undefined
): Promise<SourceNames | undefined> {
  const { kinds, degraded } = await registeredContentSnapshot();
  if (degraded) return undefined;
  const { collections = [], singles = [] } = getService("config");
  const readable =
    caller === undefined ? new Set<string>() : await readableRegistered(caller);
  const open = new Set<string>();
  const kept: string[] = [];
  for (const slug of new Set([
    ...kinds.keys(),
    ...[...collections, ...singles].map(entity => entity.slug),
    ...linkedFrom(top.fields),
  ])) {
    const mayRead =
      caller !== undefined && kinds.has(slug)
        ? readable.has(slug)
        : await readsAny(slug, caller);
    if (mayRead) open.add(slug);
    else kept.push(slug);
  }
  return { open, kept };
}

/** Which of the registered collections and Singles `caller` may read, asked of all at once. */
async function readableRegistered(
  caller: FieldsCaller
): Promise<ReadonlySet<string>> {
  const { entities } = await readableContent({
    user: { id: caller.user.id },
    ...(caller.authenticatedScope === undefined
      ? {}
      : { authenticatedScope: caller.authenticatedScope }),
  });
  return new Set(entities.map(entity => entity.slug));
}

/**
 * What judges the words of a description for one caller. Where the site can't
 * say which collections and Singles it has, no text can be held to name none
 * of them, so none is told.
 */
async function tellableTo(
  top: Level,
  mine: readonly Told[],
  caller: FieldsCaller | undefined
): Promise<Tellable> {
  const sources = await sourceNames(top, caller);
  if (sources === undefined) return () => false;
  const readableDefinitions = new Set(mine.map(each => each.stored));
  const kept: string[] = sources.kept.flatMap(name => spellingsOf({ name }));
  for (const field of declaredBeneath(top.fields)) {
    if (!readableDefinitions.has(field)) kept.push(...spellingsOf(field));
  }
  const known = [
    ...mine.flatMap(each => spellingsOf(each.stored as { name?: unknown })),
    ...sources.open,
  ];
  return namesNothingKept(
    kept.filter(name => !name.startsWith("#")),
    new Set(known.map(name => name.toLowerCase()))
  );
}

/** What a field takes, said by its options, of which the caller is told those that name nothing kept. */
function choicesOf(
  options: unknown,
  tellable: Tellable
): Pick<DescribedField, "choices"> {
  if (!Array.isArray(options)) return {};
  const choices = options.flatMap((option): DescribedChoice[] => {
    const parsed = CHOICE.safeParse(option);
    if (!parsed.success || !tellable(parsed.data.value)) return [];
    const { value, label } = parsed.data;
    if (label === undefined || label === value) return [{ value }];
    return tellable(label) ? [{ value, label }] : [];
  });
  return choices.length === 0 ? {} : { choices };
}

/** The collections a stored field links to that the caller may read. */
async function targetsOf(
  stored: unknown,
  caller: FieldsCaller | undefined
): Promise<Pick<DescribedField, "linksTo">> {
  const linksTo: string[] = [];
  for (const slug of targetSlugsOf(stored as RelationshipKeyField)) {
    if (await readsAny(slug, caller)) linksTo.push(slug);
  }
  return linksTo.length === 0 ? {} : { linksTo };
}

/** Everything describing a field asks. */
export interface Asked {
  readonly caller: FieldsCaller | undefined;
  readonly readable: FieldReadable;
  readonly tellable: Tellable;
}

/** What `inside` is told as: names, to be opened by their path. */
async function insideTold(
  inside: Inside,
  readable: FieldReadable
): Promise<Pick<DescribedField, "holds" | "accepts">> {
  if (inside.kind === "nothing") return {};
  if (inside.kind === "zone") return { accepts: [...inside.members.keys()] };
  const fields = await readableAt(inside.level, readable);
  return { holds: fields.map(each => each.field.name) };
}

/** Whether a field holds a list of values rather than a single one. */
function holdsManyValues(each: Told): boolean {
  const { field, stored } = each;
  return (
    field.hasMany === true ||
    field.type === "chips" ||
    relationHoldsReferenceList(stored as RelationshipKeyField) ||
    holdsRows(each)
  );
}

/** Whether what a field holds is a list of rows or items, each with fields of its own. */
export const holdsRows = ({ field }: Told): boolean =>
  isListField(field as Parameters<typeof isListField>[0]);

/**
 * The one-word flags a described field carries, in the order a description
 * spells them: required, many (a list), markdown (rich text), translated.
 */
function fieldFlags(
  each: Told,
  extras: { readonly required?: boolean }
): Partial<DescribedField> {
  return {
    ...(extras.required === true ? { required: true as const } : {}),
    ...(holdsManyValues(each) ? { many: true as const } : {}),
    ...(each.field.type === "richText" ? { markdown: true as const } : {}),
    ...(each.translated ? { translated: true as const } : {}),
  };
}

/** `each` as the caller of `asked` is told of it. */
export async function described(
  each: Told,
  asked: Asked
): Promise<DescribedField> {
  const { field, stored } = each;
  const { tellable, readable, caller } = asked;
  const extras = EXTRAS.parse(stored);
  const label = extras.label?.trim();
  const help = extras.admin?.description?.trim();
  return {
    name: field.name,
    // One word for a field group, whichever its definition was stored under.
    type: isFieldGroupFieldType(field.type) ? "fieldGroup" : field.type,
    ...(label !== undefined && label !== "" && tellable(label)
      ? { label }
      : {}),
    ...(help !== undefined && help !== "" && tellable(help) ? { help } : {}),
    ...fieldFlags(each, extras),
    ...choicesOf(extras.options, tellable),
    ...(await targetsOf(stored, caller)),
    ...(await insideTold(insideOf(each), readable)),
  };
}

/** The registry's record of a source, or null where there is none. */
const registered = ({ kind, slug }: SourceEntity) =>
  kind === "collection"
    ? getService("collectionRegistryService").getCollectionBySlug(slug)
    : getService("singleRegistryService").getSingleBySlug(slug);

type Registered = NonNullable<Awaited<ReturnType<typeof registered>>>;

/** Whether `record` keeps a change of a published entry as a draft, by the one rule saves ask. */
async function splitOf(kind: SourceEntity["kind"], record: Registered) {
  const localized = record.localized === true;
  const { eligible } = await schemaDraftSplit({
    status: record.status,
    versions: record.versions,
    fields: record.fields,
    slug: record.slug,
    localized,
    entityKind: kind,
  });
  return { eligible, localized };
}

/**
 * Whether a change of a published entry of `source` is kept as a draft, and whether its content is
 * kept by language; undefined where there is no such source.
 */
export async function draftSplitOf(
  source: SourceEntity
): Promise<
  { readonly eligible: boolean; readonly localized: boolean } | undefined
> {
  const record = await registered(source);
  return record === null ? undefined : splitOf(source.kind, record);
}

/** What the registry says of a source beside its fields. */
async function recordOf(source: SourceEntity) {
  const { kind } = source;
  const record = await registered(source);
  if (record === null) return undefined;
  const label = "labels" in record ? record.labels?.plural : record.label;
  const { eligible, localized } = await splitOf(kind, record);
  const languages = getService("config").localization;
  const timestamps =
    kind === "single"
      ? ["updatedAt"]
      : "timestamps" in record && record.timestamps === false
        ? []
        : ["createdAt", "updatedAt"];
  return {
    label,
    localized,
    publishes: record.status === true,
    keepsDrafts: eligible,
    languages:
      languages !== undefined
        ? [
            languages.defaultLocale,
            ...languages.locales
              .map(each => each.code)
              .filter(code => code !== languages.defaultLocale),
          ]
        : [],
    system: [
      "id",
      ...(record.status === true ? ["status"] : []),
      ...timestamps,
    ],
  };
}

/**
 * The top level of a source as `caller`, or the anonymous visitor where none is named, may read it,
 * and its record. Undefined where there is no such source, or they may read nothing of it.
 */
async function topOf(source: SourceEntity, caller: FieldsCaller | undefined) {
  const visible = await fieldsReadableBy(source, caller);
  const record = visible === undefined ? undefined : await recordOf(source);
  if (visible === undefined || record === undefined) return undefined;
  const { fields, readable } = visible;
  const top: Level = {
    fields,
    path: [],
    within: undefined,
    translates: await translatedInDocument(fields, record.localized),
  };
  return { top, record, readable };
}

/** Every field `caller` may read beneath `top`, and what a question about one of them asks. */
async function askedOf(
  top: Level,
  readable: FieldReadable,
  caller: FieldsCaller | undefined
) {
  const mine = await everyReadable(top, readable);
  const asked: Asked = {
    caller,
    readable,
    tellable: await tellableTo(top, mine, caller),
  };
  return { mine, asked };
}

/** A source opened for questions about its fields. */
export interface OpenedSource {
  readonly top: Level;
  readonly asked: Asked;
  /** A change of a published entry is kept as a draft until it is published. */
  readonly keepsDrafts: boolean;
}

/** A source `caller` may read, opened for questions about its fields. */
export async function openedSource(
  source: SourceEntity,
  caller: FieldsCaller | undefined
): Promise<OpenedSource | undefined> {
  const found = await topOf(source, caller);
  if (found === undefined) return undefined;
  const { top, readable, record } = found;
  const { asked } = await askedOf(top, readable, caller);
  return { top, asked, keepsDrafts: record.keepsDrafts };
}

/** The answer to a question about a source: its description, or that it has no such field. */
export type SourceDescription =
  | { readonly kind: "described"; readonly source: DescribedSource }
  /** No field by the path asked about that the caller may read. */
  | { readonly kind: "no-such-field" }
  /** No such source, or one the caller may read nothing of. */
  | { readonly kind: "no-such-source" };

/** What a path names: the level inside a field, or a field that holds none. */
type Opened = { readonly level: Level } | { readonly field: Told };

/**
 * What the names of a path open, one after another from `level`; or undefined
 * where the caller may read no such field.
 */
async function openedAt(
  level: Level,
  [name, ...beneath]: readonly string[],
  readable: FieldReadable
): Promise<Opened | undefined> {
  const field = (await readableAt(level, readable)).find(
    each => each.field.name === name
  );
  if (field === undefined) return undefined;
  const inside = insideOf(field);
  if (beneath.length === 0) {
    return inside.kind === "level" ? { level: inside.level } : { field };
  }
  switch (inside.kind) {
    case "nothing":
      return undefined;
    case "level":
      return openedAt(inside.level, beneath, readable);
    case "zone": {
      // The next name says which field group, and opens it by itself.
      const [group = "", ...within] = beneath;
      const member = inside.members.get(group);
      if (member === undefined) return undefined;
      return within.length === 0
        ? { level: member }
        : openedAt(member, within, readable);
    }
  }
}

/** The described fields of what a path opened: a level's fields, or the one field itself. */
async function openedFields(
  opened: Opened,
  readable: FieldReadable,
  asked: Asked
): Promise<DescribedField[]> {
  const found =
    "level" in opened
      ? await readableAt(opened.level, readable)
      : [opened.field];
  const fields: DescribedField[] = [];
  for (const each of found) {
    fields.push(await described(each, asked));
  }
  return fields;
}

/**
 * The languages a source reports: none unless it keeps content per language,
 * or a field the caller may read is translated inside a field group that does.
 */
function reportedLanguages(
  record: {
    readonly localized: boolean;
    readonly languages: readonly string[];
  },
  mine: readonly Told[]
): readonly string[] {
  return record.localized || mine.some(each => each.translated)
    ? record.languages
    : [];
}

/**
 * Describes the source `named` for `caller`, or for the anonymous visitor where none is
 * named: all of its fields, or what is inside the one at the path `field`. A
 * path that names no field and one that names a field kept from the caller are
 * answered alike.
 */
export function describeSource(
  named: SourceEntity,
  caller: FieldsCaller | undefined,
  field?: string
): Promise<SourceDescription> {
  // Every language at once, as a read that names none is judged.
  return inReadLanguage(undefined, async (): Promise<SourceDescription> => {
    const source = await topOf(named, caller);
    if (source === undefined) return { kind: "no-such-source" };
    const { top, record, readable } = source;
    const opened =
      field === undefined
        ? { level: top }
        : await openedAt(top, field.split("."), readable);
    if (opened === undefined) return { kind: "no-such-field" };
    const { mine, asked } = await askedOf(top, readable, caller);
    const { tellable } = asked;
    const fields = await openedFields(opened, readable, asked);
    const { label, publishes, keepsDrafts, system } = record;
    // One not marked translated has languages in a field group that is, and
    // says so where the caller may read a field of it.
    const languages = reportedLanguages(record, mine);
    return {
      kind: "described",
      source: {
        ...named,
        ...(label !== undefined && label !== "" && tellable(label)
          ? { label }
          : {}),
        publishes,
        keepsDrafts,
        languages,
        system,
        ...(field === undefined ? {} : { field }),
        ...("field" in opened ? { itself: true as const } : {}),
        fields,
      },
    };
  });
}
