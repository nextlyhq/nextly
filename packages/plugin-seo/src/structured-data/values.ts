/**
 * A page's details, read from its own fields: the field a content type maps
 * to each detail, or else the first field named like it, each value taken as
 * the kind of fact the detail is (text, a date, a number, a person).
 *
 * Only what was read for the page is used, so structured data states nothing
 * a visitor could not be shown: a relationship is named only where the entry
 * it holds was read, by the route, or by core as a visitor where the route
 * left its id (`related`). Nothing is read again here, so the access, the
 * language and the cache tags of those reads govern what is stated.
 *
 * @module structured-data/values
 */
import {
  addressableFields,
  NextlyError,
  getCachedNextly,
  type PageMetadataImage,
  type PageMetadataInput,
  type PluginContext,
} from "@nextlyhq/plugin-sdk";
import { extractFieldGroupReferences } from "nextly/field-group-type";

import { addressOf, imageOf } from "../resolver/page-levels";
import { valueAtPath } from "../value-path";

import {
  DETAIL_GUESSES,
  NAMED_FROM_ENTRIES,
  type StructuredDataDetail,
} from "./catalog";
import type { DetailSource } from "./rules";

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Text with something in it, trimmed; a number as its digits. */
export function textOf(value: unknown): string | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}

/**
 * A date or a date and time, as ISO 8601; nothing for anything else. A value
 * from a field that keeps a day alone (`dayOnly`) is stated as that day,
 * `2026-11-26`: the field stores it as midnight in UTC, a time nobody chose,
 * which would otherwise be stated as the moment it was published.
 */
export function dateOf(
  value: unknown,
  { dayOnly = false }: { dayOnly?: boolean } = {}
): string | undefined {
  const stated = dateTextOf(value);
  if (stated === undefined || !dayOnly) return stated;
  return new Date(stated).toISOString().slice(0, 10);
}

/** A date or a date and time, as ISO 8601, as the value states it. */
function dateTextOf(value: unknown): string | undefined {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? undefined : value.toISOString();
  }
  const text = typeof value === "string" ? value.trim() : undefined;
  if (text === undefined || text === "") return undefined;
  // Written as ISO 8601 (`2026-11-10`, `2026-11-10T09:00:00Z`), the form
  // structured data takes; any other spelling is not trusted as a date.
  if (!/^\d{4}-\d{2}-\d{2}([T ][\d:.]+(Z|[+-]\d{2}:?\d{2})?)?$/.test(text)) {
    return undefined;
  }
  return Number.isNaN(Date.parse(text)) ? undefined : text.replace(" ", "T");
}

/**
 * The pickers that keep a day with no time of day: the date field's default
 * and its month picker. Its value is stored as midnight in UTC.
 */
const DAY_PICKERS: readonly unknown[] = ["dayOnly", "monthOnly", undefined];

/**
 * Whether the page's field at a dotted path is a date field keeping a day
 * alone, among the fields its content type declares. A field it does not
 * declare, such as an entry's own save stamp, keeps its time.
 */
export async function keepsDayAlone(
  fields: unknown,
  path: string | undefined
): Promise<boolean> {
  if (path === undefined) return false;
  const field = await fieldAt(fields, path);
  if (field?.type !== "date") return false;
  const admin = isRecord(field.admin) ? field.admin : {};
  const picker = isRecord(admin.date) ? admin.date.pickerAppearance : undefined;
  return DAY_PICKERS.includes(picker);
}

/** A link that doesn't say what it links to: text it holds may be an id, which names nobody. */
const SOME_LINK: Record<string, unknown> = { type: "relationship" };

/**
 * The fields below a field: a group's own, or those of the field group it places, read from the
 * registry. Nothing where they can't be told: a field group that isn't registered, and a field that
 * holds a list of them, repeated or chosen among several, where no path names one value.
 */
async function fieldsBelow(field: Record<string, unknown>): Promise<unknown> {
  if (field.fields !== undefined) return field.fields;
  const { single, many } = extractFieldGroupReferences(field);
  if (single === undefined) return many === undefined ? [] : undefined;
  if (field.repeatable === true) return undefined;
  const nextly = await getCachedNextly();
  const group: unknown = await nextly.fieldGroups.findBySlug({
    slug: single,
    overrideAccess: true,
    disableErrors: true,
  });
  return isRecord(group) ? group.fields : undefined;
}

/**
 * The field declared at a dotted path, groups' and field groups' children included. Only the field
 * groups on the path are read.
 */
async function fieldAt(
  fields: unknown,
  path: string
): Promise<Record<string, unknown> | undefined> {
  let level: unknown = fields;
  let found: Record<string, unknown> | undefined;
  for (const part of path.split(".")) {
    if (found !== undefined) level = await fieldsBelow(found);
    if (found !== undefined && level === undefined) return SOME_LINK;
    const field: unknown = addressableFields(level).find(
      candidate => isRecord(candidate) && candidate.name === part
    );
    if (!isRecord(field)) return undefined;
    found = field;
  }
  return found;
}

/** A finite number, from a number or a number written as text. */
export function numberOf(value: unknown): number | undefined {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : undefined;
  }
  const text = textOf(value);
  if (text === undefined || !/^-?\d+(\.\d+)?$/.test(text)) return undefined;
  return Number(text);
}

/** A field's name as matched: letters and digits only, any case. */
const nameKey = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, "");

/** Whether a value holds anything: not absent, blank or an empty list. */
function present(value: unknown): boolean {
  if (Array.isArray(value)) return value.length > 0;
  return typeof value === "string"
    ? value.trim() !== ""
    : value !== undefined && value !== null;
}

/**
 * A detail as the page holds it: its value, and where it was read from.
 * `field` is the page's field it came from or would come from; it is absent
 * where nothing is mapped and no field is named like the detail.
 */
export interface DetailRead {
  value: unknown;
  field?: string;
}

/** A detail of the page: the mapped field or fixed value, else a guess. */
export function readDetail(
  document: Readonly<Record<string, unknown>>,
  detail: StructuredDataDetail,
  source: DetailSource | undefined
): DetailRead {
  if (isRecord(source)) return { value: source.value };
  if (typeof source === "string") {
    return { value: valueAtPath(document, source), field: source };
  }
  const fields = new Map(
    Object.keys(document).map(name => [nameKey(name), name])
  );
  // The first field named like the detail that holds something, else the
  // first that exists, so a problem can name the field to fill in.
  let empty: string | undefined;
  for (const guess of DETAIL_GUESSES[detail]) {
    const field = fields.get(nameKey(guess));
    if (field === undefined) continue;
    if (present(document[field])) return { value: document[field], field };
    empty ??= field;
  }
  return empty === undefined
    ? { value: undefined }
    : { value: undefined, field: empty };
}

/** A person or a thing, as structured data names it. */
export interface Named {
  name: string;
  /** Its own public address, where it has one. */
  url?: string;
  /** A person's role, where their entry gives one. */
  jobTitle?: string;
}

/** The fields an entry or a group is named by: the first that holds text. */
const NAME_FIELDS = ["name", "title", "fullName", "displayName"] as const;

/** The name an entry or a group is known by. */
function nameIn(record: Record<string, unknown>): string | undefined {
  for (const field of NAME_FIELDS) {
    const name = textOf(record[field]);
    if (name !== undefined) return name;
  }
  return undefined;
}

/** The fields a collection declares. */
async function collectionFields(
  ctx: PluginContext,
  slug: string
): Promise<unknown> {
  const collection: unknown = await ctx.services.collections.getCollection(
    slug,
    {}
  );
  return isRecord(collection)
    ? valueAtPath(collection, "schemaDefinition.fields")
    : undefined;
}

/** The fields the page's content type declares, or none where it is gone. */
export async function declaredFields(
  ctx: PluginContext,
  input: PageMetadataInput
): Promise<unknown> {
  const { source } = input;
  try {
    if (source.kind === "entry") {
      return await collectionFields(ctx, source.collection);
    }
    const singles = await ctx.services.singles.list({
      slugAllowlist: [source.slug],
    });
    return singles.data.find(single => single.slug === source.slug)?.fields;
  } catch (error) {
    if (NextlyError.isCode(error, "NOT_FOUND")) return undefined;
    throw error;
  }
}

/** A relationship field as declared, and the one collection it targets. */
interface Relation {
  /** Whether it links entries, or files of the media library. */
  type: "relationship" | "upload";
  /** The collection it holds entries of, where it targets only one. */
  target?: string;
}

/**
 * The relationship a field at a dotted path is, where it is one: each step
 * read among the fields its level stores, groups' and field groups' children included.
 */
export async function relationAt(
  fields: unknown,
  path: string
): Promise<Relation | undefined> {
  const field = await fieldAt(fields, path);
  const type = field?.type;
  if (type !== "relationship" && type !== "upload") return undefined;
  return typeof field?.relationTo === "string"
    ? { type, target: field.relationTo }
    : { type };
}

/** The relationship the page's field holding a detail is, where it is one. */
async function relationOf(
  ctx: PluginContext,
  input: PageMetadataInput,
  field: string | undefined
): Promise<Relation | undefined> {
  if (field === undefined) return undefined;
  return relationAt(await declaredFields(ctx, input), field);
}

/** The entry an item of a relationship holds, where its entry was read. */
function entryIn(
  item: unknown,
  relation: Relation | undefined
): { collection: string; entry: Record<string, unknown> } | undefined {
  if (!isRecord(item)) return undefined;
  // A relationship to several collections holds `{ relationTo, value }`.
  if (typeof item.relationTo === "string" && item.value !== undefined) {
    return isRecord(item.value)
      ? { collection: item.relationTo, entry: item.value }
      : undefined;
  }
  return relation?.target === undefined
    ? undefined
    : { collection: relation.target, entry: item };
}

/**
 * Whether an entry goes unnamed because its reader may not see its name. One
 * whose `name` was read is named by it. Otherwise a name field its collection
 * declares is looked for: a read gives every declared field, empty ones as
 * null, so one left out is one the reader may not see. What is declared is
 * looked up only then.
 */
async function nameWithheld(
  ctx: PluginContext,
  { collection, entry }: NonNullable<ReturnType<typeof entryIn>>
): Promise<boolean> {
  if (textOf(entry.name) !== undefined) return false;
  const left = NAME_FIELDS.filter(field => entry[field] === undefined);
  if (left.length === 0) return false;
  try {
    const declared = await collectionFields(ctx, collection);
    const names = await Promise.all(
      left.map(field => fieldAt(declared, field))
    );
    return names.some(field => field !== undefined);
  } catch (error) {
    if (NextlyError.isCode(error, "NOT_FOUND")) return false;
    throw error;
  }
}

/** Whether the first entry a detail holds goes unnamed (`nameWithheld`). */
export async function holdsUnnamed(
  ctx: PluginContext,
  input: PageMetadataInput,
  read: DetailRead
): Promise<boolean> {
  const value = firstOf(read);
  if (!isRecord(value)) return false;
  const held = entryIn(value, await relationOf(ctx, input, read.field));
  return held !== undefined && (await nameWithheld(ctx, held));
}

/** An entry of `collection` with its own public address, where it has one. */
async function namedEntry(
  ctx: PluginContext,
  collection: string,
  entry: Record<string, unknown>,
  locale: string | undefined,
  origin: string
): Promise<Named | undefined> {
  const name = nameIn(entry);
  if (name === undefined || (await nameWithheld(ctx, { collection, entry }))) {
    return undefined;
  }
  // The entry's address in the page's language, as the page's own canonical
  // is formed: the language's prefix or its own domain included.
  const address = await addressOf(
    ctx,
    { type: { kind: "collection", slug: collection }, key: collection },
    entry,
    locale,
    undefined
  );
  const jobTitle = jobTitleIn(entry);
  return {
    name,
    ...(address === undefined
      ? {}
      : { url: new URL(address, `${origin}/`).href }),
    ...(jobTitle === undefined ? {} : { jobTitle }),
  };
}

/** A person's role, as an author's entry may hold it. */
function jobTitleIn(record: Record<string, unknown>): string | undefined {
  return (
    textOf(record.jobTitle) ?? textOf(record.role) ?? textOf(record.position)
  );
}

/** A detail's value, the first of a list where the field holds several. */
function firstOf(read: DetailRead): unknown {
  return Array.isArray(read.value) ? read.value[0] : read.value;
}

/**
 * The person or thing a detail names: text as the name, and an entry or a
 * group by its name, an entry linked to its own page. A relationship whose
 * entry was not read names nobody: its id is not a name.
 */
export async function namedOf(
  ctx: PluginContext,
  input: PageMetadataInput,
  read: DetailRead,
  origin: string
): Promise<Named | undefined> {
  const value = firstOf(read);
  if (isRecord(value)) {
    // A relationship to several collections holds `{ relationTo, value }`.
    const inner = value.value;
    if (typeof value.relationTo === "string" && inner !== undefined) {
      return isRecord(inner)
        ? namedEntry(ctx, value.relationTo, inner, input.locale, origin)
        : undefined;
    }
    const target = (await relationOf(ctx, input, read.field))?.target;
    if (target !== undefined) {
      return namedEntry(ctx, target, value, input.locale, origin);
    }
    const name = nameIn(value);
    if (name === undefined) return undefined;
    const jobTitle = jobTitleIn(value);
    return jobTitle === undefined ? { name } : { name, jobTitle };
  }
  const text = textOf(value);
  if (text === undefined) return undefined;
  return (await relationOf(ctx, input, read.field)) === undefined
    ? { name: text }
    : undefined;
}

/** Whether a detail's value is an id alone, its entry not read. */
function idAlone(value: unknown): boolean {
  return (
    (typeof value === "string" ||
      typeof value === "number" ||
      (isRecord(value) &&
        typeof value.relationTo === "string" &&
        !isRecord(value.value))) &&
    String(isRecord(value) ? value.value : value).trim() !== ""
  );
}

/**
 * Where a detail the page holds but cannot state is fixed: `route` for an id
 * only the route can read, a file's or one whose collection the field does not
 * say, `field` for a link in a field no visitor may read, `access` for one
 * whose entry, or its name, none may read, and `retry` where core could not
 * tell.
 */
export async function heldUnread(
  ctx: PluginContext,
  input: PageMetadataInput,
  detail: StructuredDataDetail,
  read: DetailRead
): Promise<"route" | "field" | "access" | "retry" | undefined> {
  const value = firstOf(read);
  const unread = idAlone(value);
  if (!unread && !(await holdsUnnamed(ctx, input, read))) return undefined;
  const relation = await relationOf(ctx, input, read.field);
  if (relation?.type !== "relationship") return relation && "route";
  if (!isRecord(value) && relation.target === undefined) return "route";
  // Core was asked for the entry (`relatedRequestsOf`), so what it left out
  // says why (`PageMetadataInput.related`).
  if (!unread || !NAMED_FROM_ENTRIES.has(detail)) return "access";
  if (input.related === undefined) return "retry";
  const linked = input.related[read.field ?? ""];
  if (linked === undefined) return "field";
  const collection = isRecord(value) ? value.relationTo : relation.target;
  return linked[String(collection)] === undefined ? "retry" : "access";
}

/** The image a detail names: a media value read as the share image is. */
export async function pictureOf(
  ctx: PluginContext,
  read: DetailRead
): Promise<PageMetadataImage | undefined> {
  return imageOf(ctx, read.value);
}

/** The name one listed item goes by: text, or an entry or group's name. */
async function itemName(
  ctx: PluginContext,
  item: unknown,
  relation: Relation | undefined
): Promise<string | undefined> {
  if (!isRecord(item)) {
    // Text in a relationship field is an entry's id, which is not a name.
    return relation === undefined && typeof item === "string"
      ? textOf(item)
      : undefined;
  }
  const held = entryIn(item, relation);
  if (held !== undefined && (await nameWithheld(ctx, held))) return undefined;
  return nameIn(held?.entry ?? (isRecord(item.value) ? item.value : item));
}

/**
 * The names a detail lists, such as a post's tags: text, entries or groups
 * by their name, each once. A relationship the route read without its
 * entries names nothing, since an id is not a name.
 */
export async function namesOf(
  ctx: PluginContext,
  input: PageMetadataInput,
  read: DetailRead
): Promise<string[]> {
  const items = Array.isArray(read.value) ? read.value : [read.value];
  const relation = items.some(
    item => typeof item === "string" || isRecord(item)
  )
    ? await relationOf(ctx, input, read.field)
    : undefined;
  const names = await Promise.all(
    items.map(item => itemName(ctx, item, relation))
  );
  return [...new Set(names.filter(name => name !== undefined))];
}

/** Rich text's kinds of node that run on inside a line rather than start one. */
const INLINE_NODES = new Set(["link", "autolink", "hashtag", "mark"]);

/** Whether a node runs on inside its line: text, or an inline element. */
function inline(node: unknown): boolean {
  return (
    isRecord(node) &&
    (typeof node.text === "string" ||
      (typeof node.type === "string" && INLINE_NODES.has(node.type)))
  );
}

/** The text of a node and everything inside it, as it reads. */
function textIn(node: unknown, depth: number): string {
  // Rich text nests a few levels deep; a deeper value is not page text.
  if (depth > 64) return "";
  if (typeof node === "string") return node;
  if (Array.isArray(node)) {
    return node.map(each => textIn(each, depth + 1)).join(" ");
  }
  if (!isRecord(node)) return "";
  if (node.type === "linebreak") return " ";
  if (typeof node.text === "string") return node.text;
  if (node.root !== undefined) return textIn(node.root, depth + 1);
  if (!Array.isArray(node.children)) return "";
  // Text and inline elements join as stored, so a word split by formatting
  // stays one word; a block, such as a paragraph, starts a new line.
  return node.children
    .map(child => {
      const text = textIn(child, depth + 1);
      return inline(child) ? text : ` ${text} `;
    })
    .join("");
}

/**
 * The words of a value as a reader sees them: text as it is, and rich text
 * (a tree of nodes holding `text`) with its words in order, inline text run
 * together as stored and blocks apart. Nothing else.
 */
export function plainTextOf(value: unknown): string {
  return textIn(value, 0).replace(/\s+/g, " ").trim();
}

/** How many words a text has. */
export function wordCountOf(text: string): number {
  return text === "" ? 0 : text.split(" ").length;
}

/** One question a page answers, as its reader sees it. */
export interface Question {
  question: string;
  answer: string;
}

/**
 * The questions and answers a field holds: a list of items, each with its
 * question (`question`, `q`, `name` or `title`) and its answer (`answer`,
 * `a` or `text`, plain or rich text). An item missing either is left out.
 */
export function questionsOf(value: unknown): Question[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap(item => {
    if (!isRecord(item)) return [];
    const question =
      textOf(item.question) ??
      textOf(item.q) ??
      textOf(item.name) ??
      textOf(item.title);
    const answer = plainTextOf(item.answer ?? item.a ?? item.text);
    return question === undefined || answer === ""
      ? []
      : [{ question, answer }];
  });
}
