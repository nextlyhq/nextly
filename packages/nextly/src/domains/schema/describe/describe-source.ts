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
  fieldGroupSlugList,
  isFieldGroupFieldType,
} from "../../field-groups/storage/field-group-field-type";
import { isFieldLocalized } from "../../i18n/classify-fields";
import { isListField } from "../../versions/diff/field-cardinality";
import { schemaDraftSplit } from "../../versions/draft-split-eligibility";
import { componentTypeSegment } from "../../webhooks/expand-component-fields";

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
  localized: z.boolean().optional().catch(undefined),
  virtual: z.boolean().optional().catch(undefined),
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
}

/** What is inside a field: nothing, one level, or a level for each field group an item may be. */
export type Inside =
  | { readonly kind: "nothing" }
  | { readonly kind: "level"; readonly level: Level }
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
export function insideOf({
  field,
  stored,
  path,
  within,
}: ReadableField): Inside {
  const fields = field.fields;
  if (fields === undefined) return NOTHING;
  if (CONTAINERS.has(field.type)) {
    return { kind: "level", level: { fields, path, within } };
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
  });
  if (slugs.length === 1) {
    return { kind: "level", level: levelOf(only, fields, path) };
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
): Promise<ReadableField[]> {
  const found: ReadableField[] = [];
  const { fields, path, within } = level;
  for await (const each of readableFieldsOf(fields, readable, path, within)) {
    found.push(each);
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
): Promise<ReadableField[]> {
  const found = await readableAt(level, readable);
  const beneath: ReadableField[] = [];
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

/** Which collections and Singles the caller may read, of those the site has. */
async function readableSlugs(
  slugs: Iterable<string>,
  caller: FieldsCaller | undefined
): Promise<ReadonlySet<string>> {
  if (caller !== undefined) {
    const { entities } = await readableContent({
      user: { id: caller.user.id },
      ...(caller.authenticatedScope === undefined
        ? {}
        : { authenticatedScope: caller.authenticatedScope }),
    });
    return new Set(entities.map(entity => entity.slug));
  }
  const open = new Set<string>();
  for (const slug of slugs) if (await readsAny(slug, undefined)) open.add(slug);
  return open;
}

/** What judges the words of a description for one caller. */
async function tellableTo(
  top: Level,
  readable: FieldReadable,
  caller: FieldsCaller | undefined
): Promise<Tellable> {
  const mine = await everyReadable(top, readable);
  const readableDefinitions = new Set(mine.map(each => each.stored));
  const kept: string[] = [];
  for (const field of declaredBeneath(top.fields)) {
    if (!readableDefinitions.has(field)) kept.push(...spellingsOf(field));
  }
  const { kinds } = await registeredContentSnapshot();
  const known = new Set(
    mine.flatMap(each => spellingsOf(each.stored as { name?: unknown }))
  );
  const open = await readableSlugs(kinds.keys(), caller);
  for (const slug of kinds.keys()) {
    if (open.has(slug)) known.add(slug);
    else kept.push(...spellingsOf({ name: slug }));
  }
  return namesNothingKept(
    kept.filter(name => !name.startsWith("#")),
    new Set([...known].map(name => name.toLowerCase()))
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

/** The collections a field links to that the caller may read. */
async function targetsOf(
  relationTo: string | readonly string[] | undefined,
  caller: FieldsCaller | undefined
): Promise<Pick<DescribedField, "linksTo">> {
  if (relationTo === undefined) return {};
  const linksTo: string[] = [];
  for (const slug of typeof relationTo === "string"
    ? [relationTo]
    : relationTo) {
    if (await readsAny(slug, caller)) linksTo.push(slug);
  }
  return linksTo.length === 0 ? {} : { linksTo };
}

/** Everything describing a field asks. */
export interface Asked {
  readonly caller: FieldsCaller | undefined;
  readonly readable: FieldReadable;
  readonly tellable: Tellable;
  /** Whether the source keeps its content per language. */
  readonly localized: boolean;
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

/** `each` as the caller of `asked` is told of it. */
export async function described(
  each: ReadableField,
  asked: Asked
): Promise<DescribedField> {
  const { field, stored } = each;
  const { tellable, readable, caller, localized } = asked;
  const extras = EXTRAS.parse(stored);
  const label = extras.label?.trim();
  const help = extras.admin?.description?.trim();
  const holdsMany =
    field.hasMany === true ||
    field.type === "chips" ||
    isListField(field as Parameters<typeof isListField>[0]);
  return {
    name: field.name,
    // One word for a field group, whichever its definition was stored under.
    type: isFieldGroupFieldType(field.type) ? "fieldGroup" : field.type,
    ...(label !== undefined && label !== "" && tellable(label)
      ? { label }
      : {}),
    ...(help !== undefined && help !== "" && tellable(help) ? { help } : {}),
    ...(extras.required === true ? { required: true as const } : {}),
    ...(holdsMany ? { many: true as const } : {}),
    ...(field.type === "richText" ? { markdown: true as const } : {}),
    ...(isFieldLocalized(
      {
        type: field.type,
        name: field.name,
        localized: extras.localized,
        virtual: extras.virtual,
        options: extras.options,
      },
      localized
    )
      ? { translated: true as const }
      : {}),
    ...choicesOf(extras.options, tellable),
    ...(await targetsOf(field.relationTo, caller)),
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
      localized && languages !== undefined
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
 * A source as `caller`, or the anonymous visitor where none is named, may know it: its top level,
 * its record, and what every question about one of its fields asks. Undefined where there is no
 * such source, or they may read nothing of it.
 */
export async function openedSource(
  source: SourceEntity,
  caller: FieldsCaller | undefined
) {
  const visible = await fieldsReadableBy(source, caller);
  const record = visible === undefined ? undefined : await recordOf(source);
  if (visible === undefined || record === undefined) return undefined;
  const { fields, readable } = visible;
  const top: Level = { fields, path: [], within: undefined };
  const tellable = await tellableTo(top, readable, caller);
  const asked: Asked = {
    caller,
    readable,
    tellable,
    localized: record.localized,
  };
  return { top, record, asked };
}

/** The answer to a question about a source: its description, or that it has no such field. */
export type SourceDescription =
  | { readonly kind: "described"; readonly source: DescribedSource }
  /** No field by the path asked about that the caller may read. */
  | { readonly kind: "no-such-field" }
  /** No such source, or one the caller may read nothing of. */
  | { readonly kind: "no-such-source" };

/**
 * What the path `asked` names: the level inside a field, or a field that holds
 * none; or undefined where the caller may read no such field.
 */
async function openedAt(
  top: Level,
  asked: string,
  readable: FieldReadable
): Promise<
  { readonly level: Level } | { readonly field: ReadableField } | undefined
> {
  let level = top;
  const names = asked.split(".");
  for (let at = 0; at < names.length; at += 1) {
    const found = (await readableAt(level, readable)).find(
      each => each.field.name === names[at]
    );
    if (found === undefined) return undefined;
    const inside = insideOf(found);
    const last = at === names.length - 1;
    if (inside.kind === "zone") {
      if (last) return { field: found };
      at += 1;
      const member = inside.members.get(names[at] ?? "");
      if (member === undefined) return undefined;
      level = member;
      if (at === names.length - 1) return { level };
      continue;
    }
    if (last) {
      return inside.kind === "level"
        ? { level: inside.level }
        : { field: found };
    }
    if (inside.kind === "nothing") return undefined;
    level = inside.level;
  }
  return undefined;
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
    const source = await openedSource(named, caller);
    if (source === undefined) return { kind: "no-such-source" };
    const { top, record, asked } = source;
    const { readable, tellable } = asked;
    const opened =
      field === undefined
        ? { level: top }
        : await openedAt(top, field, readable);
    if (opened === undefined) return { kind: "no-such-field" };
    const fields: DescribedField[] = [];
    for (const each of "level" in opened
      ? await readableAt(opened.level, readable)
      : [opened.field]) {
      fields.push(await described(each, asked));
    }
    const { label, publishes, keepsDrafts, languages, system } = record;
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
