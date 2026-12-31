/**
 * Every reference a stored value holds, found by walking it against its
 * fields, and the same walk rewriting them by a map.
 *
 * Content refers to other content in these ways, and this walk knows all of
 * them:
 *
 *   - a relationship or upload holds ids as a column, a JSON list, a
 *     polymorphic `{ relationTo, value }`, a list of those, or an expanded
 *     `{ id, ... }`;
 *   - a rich-text tree names media files by the `src` of its image and
 *     gallery nodes;
 *   - a block document (in a `json` field or a plugin's) lists the media it
 *     uses in `assets.mediaIds` and names files by `src` or `url` in its
 *     nodes; any other JSON value names files by `src` or `url`;
 *   - a field type a plugin adds holds what its declared shape says, after
 *     what core reads in a block document when its value is one;
 *   - a group, a repeater, a nameless group's fields on the row, and a field
 *     group's instances hold any of these inside them.
 *
 * Which of these a field type uses comes from one table
 * (`field-reference-kinds`). Listing and rewriting are the same walk with a
 * different answer for each reference, so the references a rewrite changes
 * are exactly the ones a listing shows.
 *
 * Pure: it reads no database and changes nothing it is given. A rewrite
 * returns new objects only where something changed, and keeps the stored
 * form of each value: a JSON column a dialect returned as a string comes back
 * as a string.
 *
 * @module domains/data/references/content-references
 */

import { isDeepStrictEqual } from "node:util";

import type { FieldConfig } from "../../../collections/fields/types";
import { asRowBackedRelationFields } from "../../field-groups/services/field-group-utils";
import { extractFieldGroupReferences } from "../../field-groups/storage/field-group-field-type";
import { readFieldGroupType } from "../../field-groups/storage/field-group-type-key";
import { isTextByInstance } from "../../i18n/held-text";
import { UNPLACED } from "../../i18n/shared-structure";
import { mediaIdOfCopySource } from "../../media/copies/media-copies";
import {
  isBlockDocument,
  MEDIA_ID_SHAPE,
  parseStoredJson,
  type DeclaredJsonReferences,
  type FieldGroupSchemas,
} from "../../media/usage/media-references";

import { coreFieldReferenceKind } from "./field-reference-kinds";
import type {
  PluginFieldReference,
  PluginReferenceShapes,
  PreparedReferenceShape,
} from "./plugin-reference-shapes";
import {
  mappedReference,
  MEDIA_COLLECTION,
  movesFileAddress,
  type AddressReference,
  type ContentReference,
  type ReferenceMap,
} from "./reference-map";

/** What a walk reads besides the fields and the value. */
export interface ReferenceWalkContext {
  /**
   * The field-group schemas, by slug, that instances are read by. A field
   * enriched with its `componentFields` or `componentSchemas`, as a version
   * snapshot's are, is read by those when the map lacks the slug.
   */
  fieldGroupSchemas?: FieldGroupSchemas;
  /** The shapes of the field types plugins add. */
  pluginShapes?: PluginReferenceShapes;
  /**
   * Shapes for the document's own top-level fields that hold ids though
   * their type says they hold none (an id in a text field), by field name,
   * as a plugin declares them for its collections. Read in place of the
   * field type's own reading.
   */
  fieldShapes?: ReadonlyMap<string, PreparedReferenceShape>;
  /**
   * The values are a translation row's (`<table>_locales`): a repeater there
   * holds its translated rows keyed by row id (`shared-structure`), not as a
   * list.
   */
  translationOverlay?: boolean;
  /**
   * The `mediaReferences` the document's own top-level `json` fields
   * declare, by field name: the ids such a value names are media items'.
   */
  declaredJsonReferences?: DeclaredJsonReferences;
  /**
   * What a value under a key the fields don't name becomes, at any depth: a
   * version snapshot keeps the fields its document had when it was saved, so
   * such a key is one since removed or renamed. Absent: such keys are kept.
   */
  unnamedKeys?: (value: unknown) => unknown;
}

/** The id or address to store in place of a reference, or `undefined`. */
type Answer = (reference: ContentReference) => string | undefined;

interface Walk {
  schemas: FieldGroupSchemas;
  plugins: PluginReferenceShapes;
  fields: ReadonlyMap<string, PreparedReferenceShape>;
  answer: Answer;
  /**
   * Whether the map moves this address as a file's (`movesFileAddress`),
   * which makes a rich-text link holding it a file's link though no route on
   * this site says so. A listing has no map, so it says no.
   */
  movesAddress: (url: string) => boolean;
  overlay: boolean;
  declared: DeclaredJsonReferences | undefined;
  unnamed: ((value: unknown) => unknown) | undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nameOf(field: FieldConfig): string {
  const name = (field as { name?: unknown }).name;
  return typeof name === "string" ? name : "";
}

function typeOf(field: FieldConfig): unknown {
  return (field as { type?: unknown }).type;
}

function childFields(field: FieldConfig): FieldConfig[] {
  const nested = (field as { fields?: unknown }).fields;
  return Array.isArray(nested) ? (nested as FieldConfig[]) : [];
}

function joinPath(prefix: string, name: string): string {
  return prefix === "" ? name : `${prefix}.${name}`;
}

/** `items` with each mapped, or `items` itself when none changed. */
function mapItems(
  items: readonly unknown[],
  each: (item: unknown, index: number) => unknown
): unknown[] {
  let out: unknown[] | undefined;
  items.forEach((item, index) => {
    const next = each(item, index);
    if (next !== item) {
      out ??= [...items];
      out[index] = next;
    }
  });
  return out ?? (items as unknown[]);
}

/**
 * `record` with each value mapped by its key, copied once at its first
 * change, or `record` itself when none changed.
 */
function mapEntries(
  record: Record<string, unknown>,
  each: (key: string, value: unknown) => unknown
): Record<string, unknown> {
  let out: Record<string, unknown> | undefined;
  for (const [key, value] of Object.entries(record)) {
    const next = each(key, value);
    if (next === value) continue;
    out ??= { ...record };
    out[key] = next;
  }
  return out ?? record;
}

/** `record` with `key` set to `next`, or `record` itself when unchanged. */
function withKey(
  record: Record<string, unknown>,
  key: string,
  next: unknown
): Record<string, unknown> {
  return next === record[key] ? record : { ...record, [key]: next };
}

/**
 * The collections a relationship or upload field points at: `relationTo`, or
 * the Schema Builder's `options.target`. An upload naming none points at
 * media. Exported so every reader of a field's targets (the schema check a
 * copy runs among them) reads them by this one policy.
 */
export function linkTargets(declared: FieldConfig): string[] {
  // A many-to-many names its target in `options.target`, which it prefers to
  // any `relationTo` beside it; read as the row-backed field it is, the target
  // is the one in `relationTo`.
  const [field] = asRowBackedRelationFields([declared]);
  const relationTo = (field as { relationTo?: unknown }).relationTo;
  if (typeof relationTo === "string") return [relationTo];
  if (Array.isArray(relationTo)) {
    return relationTo.filter(
      (slug): slug is string => typeof slug === "string"
    );
  }
  const target = (field as { options?: { target?: unknown } }).options?.target;
  if (typeof target === "string") return [target];
  return typeOf(field) === "upload" ? [MEDIA_COLLECTION] : [];
}

function visitLinkId(
  id: string,
  collection: string | null,
  fieldPath: string,
  walk: Walk
): string {
  if (id === "") return id;
  return walk.answer({ kind: "link", fieldPath, collection, id }) ?? id;
}

/**
 * A number for a numeric id stays a number when what replaces it is a whole
 * number a JavaScript number holds exactly, written the same way; otherwise
 * the replacement is kept as the string it is.
 */
function sameKindOfId(next: string): number | string {
  if (!/^\d+$/.test(next)) return next;
  const asNumber = Number(next);
  return Number.isSafeInteger(asNumber) && String(asNumber) === next
    ? asNumber
    : next;
}

function walkLinkNumber(
  value: number,
  collection: string | null,
  fieldPath: string,
  walk: Walk
): number | string {
  const id = String(value);
  const next = visitLinkId(id, collection, fieldPath, walk);
  return next === id ? value : sameKindOfId(next);
}

/**
 * A record in a link's value: a polymorphic `{ relationTo, value }` (or a bare
 * `{ value }`) wraps the id, and an expanded record `{ id, ... }` is the item,
 * whose other fields, one named `value` among them, are its own.
 */
function walkLinkRecord(
  value: Record<string, unknown>,
  collection: string | null,
  fieldPath: string,
  walk: Walk
): Record<string, unknown> {
  // A field with one target holds the item itself when the record has an
  // id, whatever other keys the item has; only a field naming several wraps
  // its ids in `{ relationTo, value }`.
  if (collection !== null && "id" in value) {
    return withKey(
      value,
      "id",
      walkLinkValue(value.id, collection, fieldPath, walk)
    );
  }
  const own =
    typeof value.relationTo === "string" ? value.relationTo : collection;
  const key = "value" in value ? "value" : "id";
  if (!(key in value)) return value;
  return withKey(value, key, walkLinkValue(value[key], own, fieldPath, walk));
}

/**
 * A relationship's or upload's value in any stored shape. `collection` is
 * the field's single target, or `null` for one that may point at several; a
 * polymorphic value names its own.
 */
function walkLinkValue(
  value: unknown,
  collection: string | null,
  fieldPath: string,
  walk: Walk
): unknown {
  if (typeof value === "string") {
    return visitLinkId(value, collection, fieldPath, walk);
  }
  if (typeof value === "number") {
    return walkLinkNumber(value, collection, fieldPath, walk);
  }
  if (Array.isArray(value)) {
    return mapItems(value, item =>
      walkLinkValue(item, collection, fieldPath, walk)
    );
  }
  return isRecord(value)
    ? walkLinkRecord(value, collection, fieldPath, walk)
    : value;
}

/**
 * A stored address as a reference, as the walk reads every one: naming the
 * media item its route names when it is a path. Only a path names one of
 * this site's media items: a full address may be on any host, and the same
 * route on another site names that site's item. Exported so a check of what
 * a rewrite stores asks the question the walk asks.
 */
export function addressReferenceOf(
  url: string,
  fieldPath: string
): AddressReference {
  const mediaId = mediaIdOfCopySource({ url });
  return {
    kind: "address",
    fieldPath,
    url,
    ...(mediaId === undefined ? {} : { mediaId }),
  };
}

function visitAddress(url: string, fieldPath: string, walk: Walk): string {
  if (url === "") return url;
  return walk.answer(addressReferenceOf(url, fieldPath)) ?? url;
}

/**
 * Every `src` in a rich-text tree, at any depth (image and gallery nodes),
 * and every link `url` that names a media item by its route or that the map
 * moves as a file's address; any other link names a page, not a file.
 */
function isFileLink(url: string, walk: Walk): boolean {
  return mediaIdOfCopySource({ url }) !== undefined || walk.movesAddress(url);
}

function walkRichText(value: unknown, fieldPath: string, walk: Walk): unknown {
  if (Array.isArray(value)) {
    return mapItems(value, item => walkRichText(item, fieldPath, walk));
  }
  if (!isRecord(value)) return value;
  return mapEntries(value, (key, child) =>
    typeof child === "string" &&
    (key === "src" || (key === "url" && isFileLink(child, walk)))
      ? visitAddress(child, fieldPath, walk)
      : walkRichText(child, fieldPath, walk)
  );
}

/**
 * Each address under a `src` or `url` key, however deep; a list under one of
 * those keys holds addresses too. Nothing else in the value is read, so a
 * list of the value's own ids is not taken for references.
 */
function walkJsonAddresses(
  value: unknown,
  key: string | null,
  fieldPath: string,
  walk: Walk
): unknown {
  if (typeof value === "string") {
    return key === "src" || key === "url"
      ? visitAddress(value, fieldPath, walk)
      : value;
  }
  if (Array.isArray(value)) {
    return mapItems(value, item =>
      walkJsonAddresses(item, key, fieldPath, walk)
    );
  }
  if (!isRecord(value)) return value;
  return mapEntries(value, (childKey, child) =>
    walkJsonAddresses(child, childKey, fieldPath, walk)
  );
}

/**
 * Which strings in a block document's nodes are media items' ids: those its
 * `assets.mediaIds` lists, where it has the list, which is derived from its
 * nodes for exactly this; else any id-shaped string, as a likely one.
 */
interface NodeMediaIds {
  is(value: string): boolean;
  inferred: boolean;
}

/**
 * A block document's nodes: addresses under `src` or `url`, and every other
 * string that is a media item's id (`ids`) but a node's own `id`. A node holds
 * its media by id in its props and its bindings' fallbacks, so these move
 * with the list.
 */
function visitNodeString(
  value: string,
  key: string | null,
  inNode: boolean,
  ids: NodeMediaIds,
  fieldPath: string,
  walk: Walk
): string {
  if (key === "src" || key === "url") {
    return visitAddress(value, fieldPath, walk);
  }
  if ((inNode && key === "id") || !ids.is(value)) return value;
  return (
    walk.answer({
      kind: "link",
      fieldPath,
      collection: MEDIA_COLLECTION,
      id: value,
      ...(ids.inferred ? { inferred: true as const } : {}),
    }) ?? value
  );
}

function walkBlockNodes(
  value: unknown,
  key: string | null,
  inNode: boolean,
  ids: NodeMediaIds,
  fieldPath: string,
  walk: Walk
): unknown {
  if (typeof value === "string") {
    return visitNodeString(value, key, inNode, ids, fieldPath, walk);
  }
  if (Array.isArray(value)) {
    // A list under `src` or `url` holds addresses, as anywhere in JSON.
    return mapItems(value, item =>
      walkBlockNodes(item, key, false, ids, fieldPath, walk)
    );
  }
  if (!isRecord(value)) return value;
  const isNode = typeof value.type === "string" && "props" in value;
  const isBinding = "$bind" in value;
  const entryCollection = entryCollectionOf(value);
  return mapEntries(value, (childKey, child) => {
    if (isBinding && childKey === "fallback") {
      return walkBindingFallback(child, ids, fieldPath, walk);
    }
    // A link to an entry names its collection beside it, so its id is the
    // entry's, never a media item's.
    if (entryCollection !== undefined && childKey === "entryId") {
      return visitLinkId(child as string, entryCollection, fieldPath, walk);
    }
    return walkBlockNodes(child, childKey, isNode, ids, fieldPath, walk);
  });
}

/**
 * The collection a block's link to an entry names (`entryCollection` beside
 * an `entryId`), or `undefined` where the value holds no such link.
 */
function entryCollectionOf(value: Record<string, unknown>): string | undefined {
  const { entryCollection, entryId } = value;
  return typeof entryCollection === "string" &&
    entryCollection !== "" &&
    typeof entryId === "string"
    ? entryCollection
    : undefined;
}

/**
 * A binding's `fallback` (`{ $bind, fallback }`), drawn when the bound value
 * gives nothing: an address is an image's, read as one; anything else is
 * read as any value in the document is, a listed media id among them.
 */
function walkBindingFallback(
  value: unknown,
  ids: NodeMediaIds,
  fieldPath: string,
  walk: Walk
): unknown {
  if (typeof value === "string" && ADDRESS.test(value)) {
    return visitAddress(value, fieldPath, walk);
  }
  return walkBlockNodes(value, "fallback", false, ids, fieldPath, walk);
}

/** Any id-shaped string, for a document that keeps no list. */
const LIKELY_MEDIA_IDS: NodeMediaIds = {
  is: value => MEDIA_ID_SHAPE.test(value),
  inferred: true,
};

/** An address rather than a media id: absolute over HTTP, or a path. */
const ADDRESS = /^(?:https?:\/\/|\/)/i;

/**
 * The page's social image binding (`settings.seo.image`), stored as any
 * binding is: its fallback an image's address or a media id the document
 * names.
 */
function walkSeoImage(
  document: Record<string, unknown>,
  ids: NodeMediaIds,
  fieldPath: string,
  walk: Walk
): Record<string, unknown> {
  const settings = document.settings;
  if (!isRecord(settings) || !isRecord(settings.seo)) return document;
  const seo = settings.seo;
  if (!isRecord(seo.image)) return document;
  const image = walkBlockNodes(seo.image, "image", false, ids, fieldPath, walk);
  return withKey(
    document,
    "settings",
    withKey(settings, "seo", withKey(seo, "image", image))
  );
}

/** The page's own styles (`settings.styles`): addresses under `url`. */
function walkPageStyles(
  document: Record<string, unknown>,
  fieldPath: string,
  walk: Walk
): Record<string, unknown> {
  const settings = document.settings;
  if (!isRecord(settings) || !isRecord(settings.styles)) return document;
  return withKey(
    document,
    "settings",
    withKey(
      settings,
      "styles",
      walkJsonAddresses(settings.styles, null, fieldPath, walk)
    )
  );
}

/**
 * The media ids a block document names: those its `assets.mediaIds` lists,
 * where it has the list, which is derived from its nodes for exactly this;
 * else any id-shaped string, as a likely one.
 */
function documentMediaIds(document: Record<string, unknown>): NodeMediaIds {
  const assets = document.assets;
  if (!isRecord(assets) || !Array.isArray(assets.mediaIds)) {
    return LIKELY_MEDIA_IDS;
  }
  // The list as stored, so a node's id is matched against what it named.
  const listed = new Set(
    assets.mediaIds.filter((id): id is string => typeof id === "string")
  );
  return { is: value => listed.has(value), inferred: false };
}

/** A block document's `assets.mediaIds`, each id a media item's. */
function walkAssetList(
  document: Record<string, unknown>,
  fieldPath: string,
  walk: Walk
): Record<string, unknown> {
  const assets = document.assets;
  if (!isRecord(assets) || !Array.isArray(assets.mediaIds)) return document;
  const mediaIds = mapItems(assets.mediaIds, id =>
    typeof id === "string"
      ? visitLinkId(id, MEDIA_COLLECTION, fieldPath, walk)
      : id
  );
  return withKey(document, "assets", withKey(assets, "mediaIds", mediaIds));
}

/**
 * A block document: the media its `assets.mediaIds` lists; in its nodes the
 * addresses they hold and the ids of the media the list names (one with no
 * list has its nodes read for every id-shaped string); and the page's social
 * image fallback.
 */
function walkBlockDocument(
  document: Record<string, unknown>,
  fieldPath: string,
  walk: Walk
): Record<string, unknown> {
  const ids = documentMediaIds(document);
  const withAssets = walkAssetList(document, fieldPath, walk);
  const withNodes = withKey(
    withAssets,
    "nodes",
    walkBlockNodes(document.nodes, null, false, ids, fieldPath, walk)
  );
  return walkSeoImage(
    walkPageStyles(withNodes, fieldPath, walk),
    ids,
    fieldPath,
    walk
  );
}

function walkJson(value: unknown, fieldPath: string, walk: Walk): unknown {
  if (isBlockDocument(value)) return walkBlockDocument(value, fieldPath, walk);
  return walkJsonAddresses(value, null, fieldPath, walk);
}

/**
 * Where a `json` field's value names media items by id, as its declaration
 * (`mediaReferences`) says: each id at the path it gives (keys from the
 * value's root, list positions left out), or anywhere for one given with
 * none.
 */
interface DeclaredIds {
  at(path: string, id: string): boolean;
}

/**
 * The media ids a document's own top-level `json` field declares its value
 * names, or `undefined` where it declares none. A declaration that throws or
 * answers anything but `{ path?, mediaId }` pairs adds none, as the usage
 * record reads it.
 */
function declaredMediaIds(
  field: FieldConfig,
  value: unknown,
  fieldPath: string,
  walk: Walk
): DeclaredIds | undefined {
  if (fieldPath.includes(".")) return undefined;
  const byPath = idsByPath(answerOf(walk.declared?.(nameOf(field)), value));
  if (byPath.size === 0) return undefined;
  return {
    at: (path, id) =>
      byPath.get(path)?.has(id) === true ||
      byPath.get(undefined)?.has(id) === true,
  };
}

/** What a declaration answers for `value`: none when absent or it throws. */
function answerOf(
  read: ((value: unknown) => unknown) | undefined,
  value: unknown
): unknown[] {
  if (read === undefined) return [];
  try {
    const answered = read(value);
    return Array.isArray(answered) ? answered : [];
  } catch {
    return [];
  }
}

/** The declared media ids, by the path each was given at (`undefined`: none). */
function idsByPath(answered: unknown[]): Map<string | undefined, Set<string>> {
  const byPath = new Map<string | undefined, Set<string>>();
  for (const each of answered) {
    const { mediaId, path } = (each ?? {}) as {
      mediaId?: unknown;
      path?: unknown;
    };
    if (typeof mediaId !== "string" || mediaId === "") continue;
    const where = typeof path === "string" && path !== "" ? path : undefined;
    const ids = byPath.get(where) ?? new Set<string>();
    ids.add(mediaId);
    byPath.set(where, ids);
  }
  return byPath;
}

/**
 * A `json` value whose field declares its media: the ids at the declared
 * paths, and addresses under `src` or `url`.
 */
function walkDeclaredJson(
  value: unknown,
  path: string,
  key: string | null,
  ids: DeclaredIds,
  fieldPath: string,
  walk: Walk
): unknown {
  if (typeof value === "string") {
    if (key === "src" || key === "url") {
      return visitAddress(value, fieldPath, walk);
    }
    return ids.at(path, value)
      ? visitLinkId(value, MEDIA_COLLECTION, fieldPath, walk)
      : value;
  }
  if (Array.isArray(value)) {
    return mapItems(value, item =>
      walkDeclaredJson(item, path, key, ids, fieldPath, walk)
    );
  }
  if (!isRecord(value)) return value;
  return mapEntries(value, (childKey, child) =>
    walkDeclaredJson(
      child,
      path === "" ? childKey : `${path}.${childKey}`,
      childKey,
      ids,
      fieldPath,
      walk
    )
  );
}

/**
 * A `json` field's value: a block document, or a value whose field declares
 * the media ids it names, read for those ids and for addresses, or any
 * other JSON, read for addresses.
 */
function walkJsonField(
  field: FieldConfig,
  value: unknown,
  fieldPath: string,
  walk: Walk
): unknown {
  if (isBlockDocument(value)) return walkBlockDocument(value, fieldPath, walk);
  const ids = declaredMediaIds(field, value, fieldPath, walk);
  return ids === undefined
    ? walkJsonAddresses(value, null, fieldPath, walk)
    : walkDeclaredJson(value, "", null, ids, fieldPath, walk);
}

/**
 * The fields one field-group instance is read by: the schema its stored type
 * names, else the one the field names for every instance; from the walk's
 * schemas, else from the field's own enriched schema.
 */
function instanceFields(
  field: FieldConfig,
  instance: Record<string, unknown>,
  schemas: FieldGroupSchemas
): readonly FieldConfig[] | undefined {
  const type = readFieldGroupType(instance);
  const slug = type ?? extractFieldGroupReferences(field).single;
  const known = slug === undefined ? undefined : schemas.get(slug)?.fields;
  if (known) return known;
  const enriched = field as {
    componentFields?: unknown;
    componentSchemas?: Record<string, { fields?: unknown } | undefined>;
  };
  const byType = type ? enriched.componentSchemas?.[type]?.fields : undefined;
  if (Array.isArray(byType)) return byType as FieldConfig[];
  return Array.isArray(enriched.componentFields)
    ? (enriched.componentFields as FieldConfig[])
    : undefined;
}

/**
 * A field group's instances: one, or a list for a repeatable one; in a
 * translation overlay, a repeatable one's instances keyed by instance id, as
 * a repeater's rows are, and one instance's where its text is
 * (`shared-structure`). What an instance's text keeps that is laid on nothing (`UNPLACED`) may be
 * any field group's, so each one's fields read it as it is stored, and it moves as they agree.
 */
function walkFieldGroup(
  field: FieldConfig,
  value: unknown,
  fieldPath: string,
  walk: Walk
): unknown {
  const one = (instance: unknown): unknown => {
    if (!isRecord(instance)) return instance;
    const fields =
      instanceFields(field, instance, walk.schemas) ??
      (walk.overlay ? everyTypesFields(field, walk.schemas) : undefined);
    const read = fields
      ? walkFields(fields, instance, fieldPath, walk)
      : instance;
    const kept = instance[UNPLACED];
    if (!isRecord(kept)) return read;
    const every = [...walk.schemas.values()].map(({ fields: own }) => own);
    const reads = every.map(own => walkNamedFields(own, kept, fieldPath, walk));
    const agreed = agreedOn(kept, reads) as Record<string, unknown>;
    const moved = walkFields(every.flat(), kept, fieldPath, walk, agreed);
    return withKey(read, UNPLACED, moved);
  };
  if (Array.isArray(value)) return mapItems(value, one);
  const repeatable = (field as { repeatable?: unknown }).repeatable === true;
  return walk.overlay &&
    isRecord(value) &&
    (repeatable || isTextByInstance(value))
    ? mapValues(value, one)
    : one(value);
}

/**
 * `value` as `reads` of it have it, by the rule of an id no field names the collection of
 * (`mappedIdInAnyCollection`): each part as all that change it agree on, and kept where two differ.
 */
function agreedOn(value: unknown, reads: readonly unknown[]): unknown {
  const moved = reads.filter(read => !isDeepStrictEqual(read, value));
  if (moved.every(read => isDeepStrictEqual(read, moved[0]))) {
    return moved[0] ?? value;
  }
  const inside = (key: string | number, inner: unknown) =>
    agreedOn(
      inner,
      moved.map(read => (read as Record<string | number, unknown>)[key])
    );
  if (Array.isArray(value)) return mapItems(value, (v, i) => inside(i, v));
  if (isRecord(value)) return mapEntries(value, inside);
  const opened = parseStoredJson(value);
  if (opened === value) return value;
  const next = agreedOn(opened, moved.map(parseStoredJson));
  return next === opened ? value : JSON.stringify(next);
}

/**
 * Every field the types a field group offers have, for an overlay's instance,
 * which keeps its translated values without the type it records.
 */
function everyTypesFields(
  field: FieldConfig,
  schemas: FieldGroupSchemas
): FieldConfig[] | undefined {
  const { many } = extractFieldGroupReferences(field);
  const fields = (many ?? []).flatMap(slug => [
    ...(schemas.get(slug)?.fields ?? []),
  ]);
  return fields.length > 0 ? fields : undefined;
}

/**
 * A value of a field type a plugin adds. With no declared shape it is read
 * as any JSON. With one, a block document, core's own format wherever it is
 * kept, is first read for what core knows in one (its nodes' addresses and
 * links to entries, a binding's fallback, the page's social image and styles,
 * the media its index lists), then by the shape for what only the plugin can
 * tell. Any other value is the shape's alone: a string there that looks like
 * an address may not be one.
 */
function walkPluginValue(
  type: string,
  value: unknown,
  fieldPath: string,
  walk: Walk
): unknown {
  const shape = walk.plugins.get(type);
  if (!shape) return walkJson(value, fieldPath, walk);
  const read = isBlockDocument(value)
    ? walkBlockDocument(value, fieldPath, walk)
    : value;
  return walkShape(shape, read, fieldPath, walk);
}

/** A value read by a declared shape, a field type's or a field's own. */
function walkShape(
  shape: PreparedReferenceShape,
  value: unknown,
  fieldPath: string,
  walk: Walk
): unknown {
  // The plugin's visit is told only what changes, as its declaration says.
  return shape.visit(value, (reference: PluginFieldReference) => {
    const before = "url" in reference ? reference.url : reference.id;
    const after =
      "url" in reference
        ? visitAddress(reference.url, fieldPath, walk)
        : visitLinkId(reference.id, reference.collection, fieldPath, walk);
    return after === before ? undefined : after;
  });
}

function walkGroup(
  field: FieldConfig,
  value: unknown,
  fieldPath: string,
  walk: Walk
): unknown {
  return isRecord(value)
    ? walkFields(childFields(field), value, fieldPath, walk)
    : value;
}

/** `record` with each value mapped, or `record` itself when none changed. */
function mapValues(
  record: Record<string, unknown>,
  each: (value: unknown) => unknown
): Record<string, unknown> {
  return mapEntries(record, (_key, value) => each(value));
}

/**
 * A repeater's rows: a list, or, in a translation row, its translated rows
 * keyed by row id, each read as the row it translates.
 */
function walkRepeater(
  field: FieldConfig,
  value: unknown,
  fieldPath: string,
  walk: Walk
): unknown {
  const row = (each: unknown) => walkGroup(field, each, fieldPath, walk);
  if (Array.isArray(value)) return mapItems(value, row);
  return walk.overlay && isRecord(value) ? mapValues(value, row) : value;
}

function walkLink(
  field: FieldConfig,
  value: unknown,
  fieldPath: string,
  walk: Walk
): unknown {
  const targets = linkTargets(field);
  const collection = targets.length === 1 ? targets[0] : null;
  return walkLinkValue(value, collection, fieldPath, walk);
}

/** One field's value, parsed when it is JSON held as a string. */
function walkValue(
  field: FieldConfig,
  value: unknown,
  fieldPath: string,
  walk: Walk
): unknown {
  const type = typeOf(field);
  const kind = coreFieldReferenceKind(type);
  switch (kind) {
    case undefined:
      return walkPluginValue(String(type), value, fieldPath, walk);
    case "none":
      return value;
    case "link":
      return walkLink(field, value, fieldPath, walk);
    case "richText":
      return walkRichText(value, fieldPath, walk);
    case "json":
      return walkJsonField(field, value, fieldPath, walk);
    case "group":
      return walkGroup(field, value, fieldPath, walk);
    case "repeater":
      return walkRepeater(field, value, fieldPath, walk);
    case "fieldGroup":
      return walkFieldGroup(field, value, fieldPath, walk);
  }
}

/**
 * A stored value: JSON a dialect returned as a string is parsed, walked, and
 * written back as a string when anything in it changed.
 */
function walkStored(
  field: FieldConfig,
  raw: unknown,
  fieldPath: string,
  walk: Walk
): unknown {
  const value = parseStoredJson(raw);
  // A field declared to hold ids its type does not say it holds is read by
  // its declared shape; only the document's own top-level fields are named.
  const declared = walk.fields.get(fieldPath);
  const next =
    declared === undefined
      ? walkValue(field, value, fieldPath, walk)
      : walkShape(declared, value, fieldPath, walk);
  if (next === value) return raw;
  return typeof raw === "string" && value !== raw ? JSON.stringify(next) : next;
}

/** The keys `fields` hold on one object: named fields, a nameless group's. */
function namedFieldKeys(
  fields: readonly FieldConfig[],
  into: Set<string> = new Set()
): Set<string> {
  for (const field of fields) {
    const name = nameOf(field);
    if (name !== "") into.add(name);
    else if (typeOf(field) === "group")
      namedFieldKeys(childFields(field), into);
  }
  return into;
}

/**
 * One object's fields, and, where the walk reads them, the keys none of its
 * fields name (but its own `id`).
 */
function walkFields(
  fields: readonly FieldConfig[],
  holder: Record<string, unknown>,
  prefix: string,
  walk: Walk,
  out = walkNamedFields(fields, holder, prefix, walk)
): Record<string, unknown> {
  const unnamed = walk.unnamed;
  if (unnamed === undefined) return out;
  const named = namedFieldKeys(fields);
  return mapEntries(out, (key, value) =>
    key === "id" || named.has(key) ? value : unnamed(value)
  );
}

function walkNamedFields(
  fields: readonly FieldConfig[],
  holder: Record<string, unknown>,
  prefix: string,
  walk: Walk
): Record<string, unknown> {
  let out = holder;
  for (const field of fields) {
    const name = nameOf(field);
    if (name === "") {
      // A nameless group keeps its fields on the object that holds it.
      if (typeOf(field) === "group") {
        out = walkNamedFields(childFields(field), out, prefix, walk);
      }
      continue;
    }
    const raw = out[name];
    if (raw === null || raw === undefined) continue;
    out = withKey(
      out,
      name,
      walkStored(field, raw, joinPath(prefix, name), walk)
    );
  }
  return out;
}

function walkOf(
  context: ReferenceWalkContext,
  answer: Answer,
  moves: (url: string) => boolean = () => false
): Walk {
  return {
    schemas: context.fieldGroupSchemas ?? new Map(),
    plugins: context.pluginShapes ?? new Map(),
    fields: context.fieldShapes ?? new Map(),
    answer,
    movesAddress: moves,
    overlay: context.translationOverlay === true,
    declared: context.declaredJsonReferences,
    unnamed: context.unnamedKeys,
  };
}

/**
 * Every reference `values` holds through `fields`, in field order. `values`
 * is keyed by field name, as a stored row in read shape, a field group's
 * instance or a version snapshot is.
 */
export function listContentReferences(
  fields: readonly FieldConfig[],
  values: Record<string, unknown>,
  context: ReferenceWalkContext = {}
): ContentReference[] {
  const found: ContentReference[] = [];
  walkFields(
    fields,
    values,
    "",
    walkOf(context, reference => {
      found.push(reference);
      return undefined;
    })
  );
  return found;
}

/**
 * `values` with every reference `map` names replaced, and every other one
 * kept as it is. Returns `values` itself when nothing changed, and otherwise
 * a copy that shares every part that did not.
 */
export function rewriteContentReferences(
  fields: readonly FieldConfig[],
  values: Record<string, unknown>,
  map: ReferenceMap,
  context: ReferenceWalkContext = {}
): Record<string, unknown> {
  return walkFields(
    fields,
    values,
    "",
    walkOf(
      context,
      reference => mappedReference(map, reference),
      url => movesFileAddress(map, url)
    )
  );
}
