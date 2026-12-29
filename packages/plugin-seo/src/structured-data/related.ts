/**
 * The entries a page's details are named from where the page only links to
 * them: a post's author, tags and category, an event's venue.
 *
 * `relatedRequestsOf` names the ones the page holds only the ids of, core
 * reads them as a visitor, for each field a visitor may read, and
 * `withRelatedRead` puts them in place of those ids, so every reader of a
 * detail finds an entry where a visitor may read one. An entry the route
 * itself read stays as the route read it.
 *
 * @module structured-data/related
 */
import type {
  PageMetadataInput,
  PageRelatedRequest,
  PluginContext,
} from "@nextlyhq/plugin-sdk";

import { isRecord } from "../plain-values";
import { withValueAtPath } from "../value-path";

import { NAMED_FROM_ENTRIES, STRUCTURED_DATA_TYPES } from "./catalog";
import { mappedTypeOf } from "./graph";
import { relatedEntriesFor } from "./related-once";
import type { StructuredDataRules } from "./rules";
import { declaredFields, readDetail, relationAt } from "./values";

/** A relationship field of the page that one of its details is read from. */
interface LinkedField {
  path: string;
  value: unknown;
  /** The collection it holds entries of, where it targets only one. */
  target?: string;
}

/** The entry an item of a relationship names, and whether it was read. */
function linkOf(
  item: unknown,
  target: string | undefined
): { collection: string; id: string; read: boolean } | undefined {
  // A relationship to several collections holds `{ relationTo, value }`.
  if (isRecord(item) && typeof item.relationTo === "string") {
    return linkOf(item.value, item.relationTo);
  }
  const id = isRecord(item) ? item.id : item;
  return target !== undefined &&
    (typeof id === "string" || typeof id === "number")
    ? { collection: target, id: String(id), read: isRecord(item) }
    : undefined;
}

/** `entry` in the form `item` names it in. */
const holding = (item: unknown, entry: unknown): unknown =>
  isRecord(item) && typeof item.relationTo === "string"
    ? { relationTo: item.relationTo, value: entry }
    : entry;

const itemsOf = (value: unknown): readonly unknown[] =>
  Array.isArray(value) ? value : [value];

const documentOf = ({ source }: PageMetadataInput) =>
  source.kind === "entry" ? source.entry : source.document;

/**
 * The page's relationship fields that the type it is described as names a
 * detail from, a needed detail's first. What the content type declares is
 * looked up only where one of those details holds something.
 */
async function linkedFields(
  ctx: PluginContext,
  input: PageMetadataInput,
  rules: StructuredDataRules
): Promise<LinkedField[]> {
  const { type, mapping } = mappedTypeOf(input, rules);
  const { needs, uses } = STRUCTURED_DATA_TYPES[type];
  const held = [...needs, ...uses]
    .filter(detail => NAMED_FROM_ENTRIES.has(detail))
    .map(detail => readDetail(documentOf(input), detail, mapping[detail]))
    .filter(read => itemsOf(read.value).some(item => item != null));
  if (held.length === 0) return [];
  const declared = await declaredFields(ctx, input);
  const fields: LinkedField[] = [];
  for (const { field: path, value } of held) {
    if (path === undefined) continue;
    const relation = await relationAt(declared, path);
    if (relation?.type === "relationship") {
      fields.push({ path, value, target: relation.target });
    }
  }
  return fields;
}

/** `input` with the items of each linked field as `become` answers them. */
function withItems(
  input: PageMetadataInput,
  fields: readonly LinkedField[],
  become: (items: readonly unknown[], field: LinkedField) => readonly unknown[]
): PageMetadataInput {
  const document = fields.reduce((held, field) => {
    const items = become(itemsOf(field.value), field);
    const value = Array.isArray(field.value) ? items : items[0];
    return withValueAtPath(held, field.path, value);
  }, documentOf(input));
  const { source } = input;
  return {
    ...input,
    source:
      source.kind === "entry"
        ? { ...source, entry: document }
        : { ...source, document },
  };
}

/** What the page's details need read: the entries it holds only the ids of. */
export async function relatedRequestsOf(
  ctx: PluginContext,
  input: PageMetadataInput,
  rules: StructuredDataRules
): Promise<PageRelatedRequest[]> {
  const fields = await linkedFields(ctx, input, rules);
  return fields.flatMap(({ path: field, value, target }) =>
    itemsOf(value).flatMap(item => {
      const link = linkOf(item, target);
      return link === undefined || link.read
        ? []
        : [{ field, collection: link.collection, ids: [link.id] }];
    })
  );
}

/**
 * `input` with the entries core read for it (`input.related`) in place of the
 * ids its page holds. Ids no visitor may read are left out of a list that
 * names others. Where none could be read they stay, which is how a detail
 * nobody may read is told from an empty one.
 */
export async function withRelatedRead(
  ctx: PluginContext,
  input: PageMetadataInput,
  rules: StructuredDataRules
): Promise<PageMetadataInput> {
  const related = input.related ?? {};
  if (Object.keys(related).length === 0) return input;
  const fields = await linkedFields(ctx, input, rules);
  return withItems(input, fields, (items, { path, target }) => {
    const read = items.flatMap(item => {
      const link = linkOf(item, target);
      if (link === undefined || link.read) return [item];
      const entry = related[path]?.[link.collection]?.[link.id];
      return entry === undefined ? [] : [holding(item, entry)];
    });
    return read.length === 0 ? items : read;
  });
}

/**
 * `input` as its page is served, for a preview that read the page as someone
 * who may see more: the entries its details are named from are read again as
 * a visitor. The page's own values stay as they were read.
 */
export async function asVisitorsRead(
  ctx: PluginContext,
  input: PageMetadataInput,
  rules: StructuredDataRules
): Promise<PageMetadataInput> {
  const fields = await linkedFields(ctx, input, rules);
  const linked = withItems(input, fields, (items, { target }) =>
    items.map(item => {
      const link = linkOf(item, target);
      return link === undefined ? item : holding(item, link.id);
    })
  );
  const requests = await relatedRequestsOf(ctx, linked, rules);
  return {
    ...linked,
    related: await relatedEntriesFor(input, requests),
  };
}
