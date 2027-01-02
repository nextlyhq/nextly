/**
 * Keeping every pending change by part: a working draft that holds a whole document is split into
 * the shared draft and its language's draft, by comparing it with what is live.
 *
 * Before per-language storage, a document kept one draft per language, each holding the whole
 * document in that language, its shared values included. Once upgraded, a document keeps one
 * shared draft holding only shared values, and one draft per language holding only that
 * language's values (`part-drafts`). So each whole-document draft is split:
 * - its language's values become that language's draft (a draft kept under no language, as a
 *   document that is not translated keeps one, is its default language's);
 * - each shared value that differs from the live one becomes part of the shared draft. A value
 *   equal to live is a copy the draft carried, not an edit, so it starts no shared draft;
 * - where two languages' drafts changed the same shared field differently, the later save wins,
 *   and the conflict is listed for an editor.
 *
 * A shared value with no column on the live row (one kept in a table of its own) cannot be told
 * from a copy, so it is kept as an edit: a pending change is never dropped.
 *
 * A repeater or group that keeps one structure across languages is split too: the text inside
 * becomes the language's draft, keyed by row id, and the structure becomes part of the shared
 * draft where it differs from the live one. A group holding only text, at its own level and in
 * every group inside, reads the same held whole as its text alone; where the document has no
 * structure for it yet (none live, none in a draft kept under no language), a language's draft
 * holding its text is split as whole, so the group it brings into being is the shared draft's.
 * Once split, the shared draft holds that structure, so a run again finds nothing to split.
 *
 * A draft saved since drafts are kept by part says so on its row (`recordedByPart`). Of its values
 * only those move that are no longer the language's, or that prove to be held whole
 * (`leavesItsLanguage`); every other stays as stored, a name the configuration no longer has among
 * them, which is what a field taken out leaves behind.
 *
 * @module cli/commands/upgrade-steps/localisation-drafts
 */
import { isDeepStrictEqual } from "node:util";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { isRichTextValue } from "@nextlyhq/blocks-engine";
import { sql } from "drizzle-orm";

import type { DataFieldType } from "../../../collections/fields/types";
import { isUuid } from "../../../domains/collections/services/collection-id";
import { extractFieldGroupReferences } from "../../../domains/field-groups/storage/field-group-field-type";
import { readFieldGroupType } from "../../../domains/field-groups/storage/field-group-type-key";
import { isBlank } from "../../../domains/i18n/blank-value";
import { heldOverlayOf } from "../../../domains/i18n/held-text";
import { storesPerLanguage } from "../../../domains/i18n/per-language-storage";
import type { LaidOutEntity } from "../../../domains/i18n/per-language-storage-layout";
import {
  holdsText,
  holdsUnkeyedText,
  isWholeValue,
  sameStructure,
  splitSharedStructure,
  type SharedStructureShape,
  type StructuredField,
} from "../../../domains/i18n/shared-structure";
import { introspectLiveColumns } from "../../../domains/schema/pipeline/diff/introspect-live";
import { SHARED_PART_ALONE } from "../../../domains/versions/changed-parts";
import {
  draftSlotParts,
  partKeysOf,
  type PartKeys,
} from "../../../domains/versions/part-drafts";
import {
  sameSharedValue,
  snapshotRecord,
} from "../../../domains/versions/shared-publish-base";
import {
  partsFromStorage,
  VersionsRepository,
  WORKING_DRAFT_SHAPE,
  type VersionRef,
  type VersionRow,
} from "../../../domains/versions/versions-repository";
import { NextlyError } from "../../../errors/nextly-error";
import { VERSIONS_TABLE } from "../../../schemas/versions/types";
import { addressableFieldsOf } from "../../../shared/addressable-fields";
import { toSnakeCase } from "../../../shared/lib/case-conversion";
import { parsedValue } from "../../../shared/lib/json-column-value";
import { isPlainObject } from "../../../shared/lib/plain-copy";
import {
  NOTHING_CHANGED,
  type UpgradeReport,
  type UpgradeStepContext,
} from "../upgrade-step";

import {
  assertVersionHistoryReady,
  siteEntities,
  siteLanguages,
  versionHistoryReady,
} from "./localisation-site";

/** A document whose pending changes are kept whole, with what splitting them needs. */
interface DocumentToSplit {
  entity: LaidOutEntity;
  keys: PartKeys;
  /** The names of its repeaters, groups and component fields. */
  containers: ReadonlySet<string>;
  /** Those a language's draft already keeps its text of, apart from what the languages share. */
  keptApart: ReadonlySet<string>;
  /** By language, the groups its draft saved by part holds whole all the same (`holdsItsShared`). */
  groupsHeldWhole: ReadonlyMap<string | null, ReadonlySet<string>>;
  ref: VersionRef;
  drafts: VersionRow[];
  /**
   * The groups the document has no structure for yet, none live and none in a draft kept under no
   * language, that a language's draft holds text in: that draft holds the group whole.
   */
  structureless: ReadonlySet<string>;
}

/** A working draft as stored, with the columns naming the parts its save wrote. */
type StoredDraft = VersionRow & {
  changedLocales?: unknown;
  sharedChanged?: unknown;
};

/** Whether `draft`'s row says it holds its language's part alone, as every save by part records. */
function recordedByPart(draft: StoredDraft): boolean {
  const parts = partsFromStorage(draft.changedLocales, draft.sharedChanged);
  return draft.locale !== null && parts !== null && !parts.shared;
}

/**
 * Whether a language's value of a container can only be the whole value: it is a list of rows, where
 * its text alone is keyed by row id, or a component instance with its type, which the structure
 * alone keeps; or it holds one in a container inside (`shape`). A value under any other name is no
 * proof: a field since taken out, shared or changed to another type left its text there.
 */
function provesWhole(value: unknown, shape?: SharedStructureShape): boolean {
  const held = parsedValue(value);
  if (Array.isArray(held)) return true;
  if (!isPlainObject(held)) return false;
  return (
    readFieldGroupType(held) !== undefined ||
    Object.entries(shape?.inner ?? {}).some(([name, nested]) =>
      provesWhole(held[name], nested)
    )
  );
}

/** Whether `value` is one `field`, a choice, offers. */
function isOption(field: StructuredField, value: unknown): boolean {
  const { options } = field as { options?: unknown };
  return (
    Array.isArray(options) &&
    options.some(option =>
      isPlainObject(option) ? option.value === value : option === value
    )
  );
}

/**
 * What a value says of the field whose name it is held under: that it can only be that field's own
 * (`true`), that it is none the field could have (`false`), or that it could be either, as a text a
 * person typed there before the field changed (`undefined`).
 */
type Told = boolean | undefined;

/** What a value of a field sharing a text says: any text may be one typed there before. */
const asText = (_field: StructuredField, one: unknown): Told =>
  typeof one === "string" ? undefined : false;

/** What a value of a choice says: an option may have been typed there too. */
const asOption = (field: StructuredField, one: unknown): Told =>
  isOption(field, one) ? undefined : false;

/**
 * Whether `one` is a document's id, a UUID, which nobody types: alone, beside its collection's name,
 * or in the document itself. An id of another form, brought along by an import say, reads as a text
 * and leaves its group as stored: that pending change stays unpublished, and nothing live is lost.
 */
const asDocument = (_field: StructuredField, one: unknown): Told => {
  const named = isPlainObject(one) && Object.hasOwn(one, "value");
  const held = named ? one.value : one;
  return isUuid(isPlainObject(held) ? held.id : held);
};

/** What a value of a field taking any says: a text, plain or rich, may be one typed there before. */
const asAnything = (_field: StructuredField, one: unknown): Told =>
  typeof one === "string" || isRichTextValue(one) ? undefined : true;

/**
 * By field type, what one value says of its field. Every type that holds no fields of its own is
 * here, so a new one has to be decided.
 */
const KINDS: Record<
  Exclude<DataFieldType, "repeater" | "group" | "component" | "fieldGroup">,
  (field: StructuredField, one: unknown) => Told
> = {
  text: asText,
  textarea: asText,
  email: asText,
  code: asText,
  icon: asText,
  password: asText,
  chips: asText,
  richText: (_field, one) => (isRichTextValue(one) ? undefined : false),
  number: (_field, one) => typeof one === "number",
  checkbox: (_field, one) =>
    typeof one === "boolean" || typeof one === "number",
  date: (_field, one) =>
    typeof one === "string" && !Number.isNaN(Date.parse(one))
      ? undefined
      : false,
  select: asOption,
  radio: asOption,
  relationship: asDocument,
  upload: asDocument,
  json: asAnything,
};

/**
 * What the value of a container inside a group says. Its rows, or its instances with their type,
 * are the container's own, which no text is kept as. Any other value is not: kept by row id it is
 * the text alone of a list that was translated, which a whole group never holds.
 */
function containerTold(field: StructuredField, value: unknown): Told {
  const isOwn = (one: unknown) =>
    isPlainObject(one) &&
    (field.type === "repeater" || readFieldGroupType(one) !== undefined);
  if (Array.isArray(value)) {
    return value.length === 0 ? undefined : value.every(isOwn);
  }
  return field.type !== "repeater" && isOwn(value);
}

/**
 * What `value` says of `field`, by its type; a field type of a plugin's is judged as one taking any
 * value. A list of a field's values is judged by each of them, and an empty one says nothing, as a
 * blank value does.
 */
function ofItsKind(field: StructuredField, value: unknown): Told {
  if (isBlank(value)) return undefined;
  if (isContainer(field)) return containerTold(field, value);
  const kind = Object.hasOwn(KINDS, field.type)
    ? KINDS[field.type as keyof typeof KINDS]
    : asAnything;
  const told = (Array.isArray(value) ? value : [value]).map(one =>
    kind(field, one)
  );
  if (told.includes(false)) return false;
  return told.includes(true) ? true : undefined;
}

/** The shape of a group that translates nothing, as one is once its last text field is taken out. */
const NOTHING_TRANSLATED: SharedStructureShape = {
  kind: "group",
  texts: [],
  inner: {},
};

/**
 * What each value a group shares, at every depth, says of `held`, the group as a language's draft
 * holds it. `live` is the live group.
 */
function toldByItsShared(
  level: readonly StructuredField[],
  shape: SharedStructureShape,
  held: unknown,
  live: unknown
): Told[] {
  const here = isPlainObject(held) ? held : {};
  const there = isPlainObject(live) ? live : {};
  return addressableFieldsOf(level).flatMap(field => {
    const name = field.name ?? "";
    if (shape.texts.includes(name)) return [];
    return toldByField(field, shape.inner[name], here[name], there[name]);
  });
}

/**
 * The same for one field a group shares, or translates inside (`inner`): what its value is told by
 * (`ofItsKind`), and `false` for one that is missing although the live group has it, since the live
 * one would go with it. A group inside is read value by value.
 */
function toldByField(
  field: StructuredField,
  inner: SharedStructureShape | undefined,
  held: unknown,
  live: unknown
): Told[] {
  if (field.type === "group" && (isBlank(held) || isPlainObject(held))) {
    const shape = inner ?? NOTHING_TRANSLATED;
    return toldByItsShared(field.fields ?? [], shape, held, live);
  }
  if (held === undefined) return [isEmptyValue(live) ? undefined : false];
  return [ofItsKind(field, held)];
}

/**
 * Whether a group's value in a language's draft holds what the group shares, so that it is the
 * whole value and not its text alone: a release between the two saved by part and still kept a
 * group translated whole in its language's. It holds one value at least that can only be the
 * field's own, and none that speaks against it (`toldByItsShared`). Short of that the name may be a
 * text field's from before it was shared or changed type, and the group is left as its text, a date
 * or a choice in it too: a shared value changed in it then stays unpublished, where taking a
 * leftover text for one would put it live in every language.
 */
function holdsItsShared(
  fields: readonly StructuredField[],
  shape: SharedStructureShape,
  held: unknown,
  live: unknown
): boolean {
  const told = toldByItsShared(
    fields,
    shape,
    parsedValue(held),
    parsedValue(live)
  );
  return told.includes(true) && !told.includes(false);
}

/** Whether a live value holds nothing: blank, or a list without rows. */
function isEmptyValue(value: unknown): boolean {
  return isBlank(value) || (Array.isArray(value) && value.length === 0);
}

/** Whether `field` holds values of its own inside: a repeater, a group or a component field. */
function isContainer(field: StructuredField): boolean {
  const { single, many } = extractFieldGroupReferences(field);
  return (
    field.type === "repeater" ||
    field.type === "group" ||
    single !== undefined ||
    many !== undefined
  );
}

/** The names of an entity's containers, those an unnamed group only lays out among them. */
function containersOf(entity: LaidOutEntity): ReadonlySet<string> {
  return new Set(
    addressableFieldsOf(entity.fields as readonly StructuredField[])
      .filter(isContainer)
      .flatMap(field => (typeof field.name === "string" ? [field.name] : []))
  );
}

/**
 * Whether a value in a language's draft saved by part is not that language's to keep: a field every
 * language shares by now, or a container held whole. A container that translates nothing any more
 * is shared, but the text kept for it is no value of it, so only one held whole moves.
 */
function leavesItsLanguage(
  {
    keys,
    containers,
    groupsHeldWhole,
  }: Pick<DocumentToSplit, "keys" | "containers" | "groupsHeldWhole">,
  locale: string | null,
  key: string,
  held: unknown
): boolean {
  // A repeater or group still translated as a whole is the language's own, its whole value too.
  if (keys.language.has(key)) return false;
  const shape = keys.structured.get(key);
  if (shape || containers.has(key)) {
    return (
      groupsHeldWhole.get(locale)?.has(key) === true || provesWhole(held, shape)
    );
  }
  return keys.shared.has(key);
}

/**
 * The containers `drafts` keep by part: a draft saved by part holds its language's text of them. A
 * draft under no language then holds no such container whole, whatever text is in it, so nothing in
 * it is the default language's to have. None where that draft's row names no parts: it is a whole
 * document then, stored before any save named them, as every shared draft since does.
 */
function containersKeptApart(
  drafts: readonly VersionRow[],
  { keys, containers }: Pick<DocumentToSplit, "keys" | "containers">
): ReadonlySet<string> {
  const wholeDocument = drafts.some(
    ({ locale, changedLocales, sharedChanged }: StoredDraft) =>
      locale === null &&
      partsFromStorage(changedLocales, sharedChanged) === null
  );
  if (wholeDocument) return new Set();
  return new Set(
    drafts
      .filter(recordedByPart)
      .flatMap(draft => Object.entries(snapshotRecord(draft.snapshot)))
      .filter(
        ([key, held]) =>
          containers.has(key) && !provesWhole(held, keys.structured.get(key))
      )
      .map(([key]) => key)
  );
}

/** Whether `snapshot` holds any of `keys`. */
function holdsAny(
  snapshot: Record<string, unknown>,
  keys: ReadonlySet<string>
): boolean {
  return Object.keys(snapshot).some(key => keys.has(key));
}

/**
 * Whether a draft's value of a structured field holds more than its part: a language's draft
 * holding the field's whole value, or one kept under no language holding its text.
 */
function structuredKeptWhole(
  locale: string | null,
  value: unknown,
  shape: SharedStructureShape
): boolean {
  return locale === null ? holdsText(value, shape) : isWholeValue(value, shape);
}

/**
 * Whether a working draft holds more than its part: a language's draft holding a shared value,
 * or one kept under no language holding a language's value, or either holding more than its
 * share of a structured field.
 */
function keptWhole(
  draft: VersionRow,
  document: Pick<
    DocumentToSplit,
    "keys" | "containers" | "keptApart" | "groupsHeldWhole"
  >
): boolean {
  const { keys, keptApart } = document;
  const snapshot = snapshotRecord(draft.snapshot);
  if (recordedByPart(draft)) {
    return Object.entries(snapshot).some(([key, held]) =>
      leavesItsLanguage(document, draft.locale, key, held)
    );
  }
  const structuredWhole = [...keys.structured].some(
    ([key, shape]) =>
      Object.hasOwn(snapshot, key) &&
      !(draft.locale === null && keptApart.has(key)) &&
      structuredKeptWhole(draft.locale, snapshot[key], shape)
  );
  return (
    structuredWhole ||
    (draft.locale === null
      ? holdsAny(snapshot, keys.language)
      : holdsAny(snapshot, keys.shared))
  );
}

/**
 * The groups of one document (`DocumentToSplit.structureless`) a language's draft holds text in
 * while the document has no structure for them: none in a draft kept under no language, and none
 * on its live row. The live row is read only where a draft holds such text. A draft saved by part is
 * not asked: the save that brought a group into being put its structure in the shared draft, so a
 * document without it has had the group removed since.
 */
async function structurelessGroups(
  adapter: DrizzleAdapter,
  document: Pick<DocumentToSplit, "entity" | "keys" | "ref">,
  drafts: readonly VersionRow[]
): Promise<Set<string>> {
  const snapshots = drafts
    .filter(draft => !recordedByPart(draft))
    .map(draft => ({
      locale: draft.locale,
      snapshot: snapshotRecord(draft.snapshot),
    }));
  const candidates = [...document.keys.structured]
    .filter(
      ([key, shape]) =>
        shape.kind === "group" &&
        !snapshots.some(
          ({ locale, snapshot }) =>
            locale === null && Object.hasOwn(snapshot, key)
        ) &&
        snapshots.some(
          ({ locale, snapshot }) =>
            locale !== null &&
            Object.hasOwn(snapshot, key) &&
            holdsText(snapshot[key], shape)
        )
    )
    .map(([key]) => key);
  if (candidates.length === 0) return new Set();
  const live = await liveRowOf(adapter, document);
  return new Set(
    candidates.filter(key => {
      const column = toSnakeCase(key);
      // No live row or column to judge by: nothing is guessed, the draft is read as it is.
      return (
        live !== undefined &&
        column in live &&
        sameStructure(live[column], null)
      );
    })
  );
}

/**
 * The groups of one document (`DocumentToSplit.groupsHeldWhole`) a draft saved by part holds whole,
 * told by what they share. The live row is read only where such a draft holds a value a group
 * shares by name.
 */
async function groupsHeldWhole(
  adapter: DrizzleAdapter,
  document: Pick<DocumentToSplit, "entity" | "keys" | "ref">,
  drafts: readonly VersionRow[]
): Promise<DocumentToSplit["groupsHeldWhole"]> {
  const groups = new Map(
    addressableFieldsOf(
      document.entity.fields as readonly StructuredField[]
    ).flatMap(field => {
      const { name } = field;
      if (typeof name !== "string" || field.type !== "group") return [];
      const shape = document.keys.structured.get(name) ?? NOTHING_TRANSLATED;
      return [[name, { fields: field.fields ?? [], shape }]];
    })
  );
  const told = (live: Record<string, unknown> | undefined) =>
    new Map(
      drafts.filter(recordedByPart).flatMap(draft => {
        const whole = Object.entries(snapshotRecord(draft.snapshot))
          .filter(([key, held]) => {
            const group = groups.get(key);
            return (
              group !== undefined &&
              holdsItsShared(
                group.fields,
                group.shape,
                held,
                live?.[toSnakeCase(key)]
              )
            );
          })
          .map(([key]) => key);
        return whole.length > 0 ? [[draft.locale, new Set(whole)]] : [];
      })
    );
  // With nothing live none is missing: what is not told then is not told beside the live row.
  if (told(undefined).size === 0) return new Map();
  return told(await liveRowOf(adapter, document));
}

/** Every document with a pending change kept whole, entity by entity. */
async function documentsToSplit(
  context: UpgradeStepContext
): Promise<DocumentToSplit[]> {
  const adapter = context.adapter as unknown as DrizzleAdapter;
  const found: DocumentToSplit[] = [];
  // An earlier release's version history is split only once it is laid out as this one keeps it.
  await assertVersionHistoryReady(context);
  if (!(await versionHistoryReady(context))) return found;
  const entities = await siteEntities(context);
  // The site's components, by slug: a component field is split by part as the running site
  // splits it, its instances to the shared draft and their text to the language's.
  const components = new Map(
    entities
      .filter(entity => entity.kind === "component")
      .map(entity => [entity.slug, entity.fields as readonly StructuredField[]])
  );
  for (const entity of entities) {
    // Only collection entries and Singles keep pending changes; a component's are its parent's.
    if (entity.kind === "component") continue;
    const drafts = await adapter.select<VersionRow>(VERSIONS_TABLE, {
      where: {
        and: [
          { column: "scopeKind", op: "=", value: entity.kind },
          { column: "scopeSlug", op: "=", value: entity.slug },
          ...WORKING_DRAFT_SHAPE,
        ],
      },
    });
    if (drafts.length === 0) continue;
    // Classified by where the entity's values are stored, as a save classifies them: under
    // per-language storage an entity that is not translated still keeps its translatable fields
    // per language, so a pending text edit belongs to a language's draft.
    const keys = await partKeysOf(entity.fields, {
      translated: storesPerLanguage(entity),
      components: slug => components.get(slug),
    });
    const containers = containersOf(entity);
    const byEntry = new Map<string, VersionRow[]>();
    for (const draft of drafts) {
      byEntry.set(draft.entryId, [
        ...(byEntry.get(draft.entryId) ?? []),
        draft,
      ]);
    }
    for (const [entryId, entryDrafts] of byEntry) {
      const ref = { scopeKind: entity.kind, scopeSlug: entity.slug, entryId };
      const keptApart = containersKeptApart(entryDrafts, {
        keys,
        containers,
      });
      const judged = {
        keys,
        containers,
        keptApart,
        groupsHeldWhole: await groupsHeldWhole(
          adapter,
          { entity, keys, ref },
          entryDrafts
        ),
      };
      const structureless = await structurelessGroups(
        adapter,
        { entity, keys, ref },
        entryDrafts
      );
      if (
        structureless.size === 0 &&
        !entryDrafts.some(draft => keptWhole(draft, judged))
      ) {
        continue;
      }
      found.push({
        entity,
        ...judged,
        ref,
        drafts: entryDrafts,
        structureless,
      });
    }
  }
  return found;
}

/** A shared field changed by two languages' drafts, and which save won. */
interface SharedConflict {
  field: string;
  earlier: string;
  later: string;
}

/** What one document's drafts become once kept by part. */
interface SplitDrafts {
  /** The shared draft's values, where any shared value differs from live. */
  shared: Record<string, unknown>;
  /** Each language's draft values. */
  languages: Map<string, Record<string, unknown>>;
  conflicts: SharedConflict[];
  /** Conflicts whose two saves were made at the same moment, so neither is the later. */
  ties: SharedConflict[];
  /** Each field a draft holds text in on a row or instance with no id, as `field (language)`. */
  unkeyed: string[];
}

/** The time a draft was last saved, for ordering its document's drafts oldest first. */
function savedAt(draft: VersionRow): number {
  const at = draft.updatedAt ?? draft.createdAt;
  return at === undefined || at === null ? 0 : new Date(at).getTime();
}

/**
 * Whether a draft's value for `key` is an edit of a shared field: a shared field whose value
 * differs from live. A value equal to live is a copy the whole-document draft carried; a draft
 * already shared keeps every shared value it holds, each saved as an edit.
 */
function isSharedEdit(
  document: DocumentToSplit,
  live: Record<string, unknown> | undefined,
  alreadyShared: boolean,
  key: string,
  value: unknown
): boolean {
  const structured = document.keys.structured.has(key);
  if (!document.keys.shared.has(key) && !structured) return false;
  if (alreadyShared || !live) return true;
  const column = toSnakeCase(key);
  if (!(column in live)) return true;
  // A structure is compared as a structure (`sameStructure`): a blank value inside reads as an
  // absent one, and a structure coming to be is a change even while it holds nothing.
  return structured
    ? !sameStructure(live[column], value)
    : !sameSharedValue(live[column], value);
}

/** Where each language's value of a field came from, by `[slot, field]`. */
type LanguageOrigins = Map<
  string,
  { value: unknown; from: string; at: number }
>;

/**
 * Records `draft`'s value of the language field `key` for its language (`slot`), and returns the
 * tie it makes, if any: a pending change kept under no language and one kept under the default
 * language both become that language's draft, and where they hold different values for one field
 * and were saved at the same moment, the order the rows were read in would pick the value kept.
 */
function languageValueTie(
  origins: LanguageOrigins,
  slot: string,
  key: string,
  value: unknown,
  draft: VersionRow
): SharedConflict | undefined {
  const at = savedAt(draft);
  const from = draft.locale ?? "no language";
  const id = JSON.stringify([slot, key]);
  const earlier = origins.get(id);
  origins.set(id, { value, from, at });
  if (
    earlier === undefined ||
    earlier.from === from ||
    earlier.at !== at ||
    sameSharedValue(earlier.value, value)
  ) {
    return undefined;
  }
  return { field: key, earlier: earlier.from, later: from };
}

/** What one document's drafts become, as they are read oldest save first. */
interface SplitState {
  shared: Map<string, { value: unknown; from: string; at: number }>;
  languages: Map<string, Record<string, unknown>>;
  conflicts: SharedConflict[];
  ties: SharedConflict[];
  languageOrigins: LanguageOrigins;
  unkeyed: string[];
}

/**
 * Records a shared edit of `key` saved `at` (from `from`): a later save's value replaces an earlier
 * one, and where they differ the disagreement is recorded, as a tie where both were saved at the
 * same moment, since the order the rows were read in would then pick the value kept.
 */
function recordSharedEdit(
  state: SplitState,
  key: string,
  value: unknown,
  from: string,
  at: number
): void {
  const earlier = state.shared.get(key);
  if (earlier && !sameSharedValue(earlier.value, value)) {
    const conflict = { field: key, earlier: earlier.from, later: from };
    if (earlier.at === at) state.ties.push(conflict);
    else state.conflicts.push(conflict);
  }
  state.shared.set(key, { value, from, at });
}

/**
 * Keeps `value` as `slot`'s own for `key`: two drafts saved at one moment for one language that
 * hold different values are a tie the order rows are read in would settle.
 */
function keepForLanguage(
  state: SplitState,
  draft: VersionRow,
  slot: string,
  key: string,
  value: unknown
): void {
  const tie = languageValueTie(state.languageOrigins, slot, key, value, draft);
  if (tie) state.ties.push(tie);
  state.languages.set(slot, { ...state.languages.get(slot), [key]: value });
}

/**
 * A held value of `key` as a shared edit judges it: for a structured field, its text goes to the
 * language's draft, by row id, and its structure is returned to be judged as a shared value is;
 * any other field's value as it is. `undefined` where nothing is left to judge: a language's draft
 * already holding the text alone keeps it whole as that language's.
 */
function structureOfDraftValue(
  state: SplitState,
  document: DocumentToSplit,
  draft: VersionRow,
  slot: string,
  key: string,
  held: unknown
): unknown {
  const shape = document.keys.structured.get(key);
  if (!shape) return held;
  if (draft.locale === null && document.keptApart.has(key)) return held;
  const keepText = (text: unknown) =>
    keepForLanguage(state, draft, slot, key, text);
  // A group the document has no structure for is held whole by a language's draft holding its
  // text (`structureless`), though it reads the same as its text alone.
  if (
    draft.locale !== null &&
    !recordedByPart(draft) &&
    !structuredKeptWhole(draft.locale, held, shape) &&
    !document.structureless.has(key)
  ) {
    keepText(held);
    return undefined;
  }
  // Text on a row or component instance with no id cannot be filed by row: a split leaves it on
  // the structure, the shared draft's, where any language's publish would take it live. An earlier
  // release kept no id on an instance held inline, so such a draft is refused rather than guessed
  // at by position: its rows need not be the live row's.
  if (holdsUnkeyedText(held, shape)) {
    state.unkeyed.push(`${key} (${draft.locale ?? "no language"})`);
  }
  const split = splitSharedStructure(held, shape);
  // Kept as a held draft keeps a language's text: a one-instance group's by the id of the instance
  // this draft holds (`heldOverlayOf`), so it is laid only on that instance.
  if (split.overlay !== undefined) {
    keepText(heldOverlayOf(split.overlay, split.structure, shape));
  }
  return split.structure;
}

/** Reads one draft into `state`: each language value under its language, each shared edit as one. */
function readDraft(
  state: SplitState,
  document: DocumentToSplit,
  live: Record<string, unknown> | undefined,
  defaultLocale: string,
  draft: VersionRow
): void {
  const snapshot = snapshotRecord(draft.snapshot);
  // A draft under no language that holds only shared values is already the shared draft: its
  // values were saved as shared edits, so each is kept as one.
  const alreadyShared = draft.locale === null && !keptWhole(draft, document);
  const slot = draft.locale ?? defaultLocale;
  for (const [key, held] of Object.entries(snapshot)) {
    if (
      document.keys.language.has(key) ||
      (recordedByPart(draft) &&
        !leavesItsLanguage(document, draft.locale, key, held))
    ) {
      keepForLanguage(state, draft, slot, key, held);
      continue;
    }
    const value = structureOfDraftValue(
      state,
      document,
      draft,
      slot,
      key,
      held
    );
    if (value === undefined) continue;
    if (!isSharedEdit(document, live, alreadyShared, key, value)) continue;
    recordSharedEdit(
      state,
      key,
      value,
      alreadyShared ? "shared" : slot,
      savedAt(draft)
    );
  }
}

/**
 * Split one document's drafts against its live row (`live`, by column): oldest save first, so a
 * later save's shared value replaces an earlier one, each such disagreement recorded.
 */
function splitDrafts(
  document: DocumentToSplit,
  live: Record<string, unknown> | undefined,
  defaultLocale: string
): SplitDrafts {
  const state: SplitState = {
    shared: new Map(),
    languages: new Map(),
    conflicts: [],
    ties: [],
    languageOrigins: new Map(),
    unkeyed: [],
  };
  const ordered = [...document.drafts].sort((a, b) => savedAt(a) - savedAt(b));
  for (const draft of ordered) {
    readDraft(state, document, live, defaultLocale, draft);
  }
  return {
    shared: Object.fromEntries(
      [...state.shared].map(([key, { value }]) => [key, value])
    ),
    languages: state.languages,
    conflicts: state.conflicts,
    ties: state.ties,
    unkeyed: state.unkeyed,
  };
}

/**
 * The live row of `document`, by column: the columns of its shared fields that its main table
 * has, read through a statement since the upgrade's connection registers no content tables.
 * Nothing where the document has no row, or none of those columns.
 */
async function liveRowOf(
  adapter: DrizzleAdapter,
  document: Pick<DocumentToSplit, "entity" | "keys" | "ref">
): Promise<Record<string, unknown> | undefined> {
  const { tables } = await introspectLiveColumns(
    adapter.getDrizzle(),
    adapter.dialect,
    [document.entity.tableName]
  );
  const present = new Set(
    (tables[0]?.columns ?? []).map(column => column.name)
  );
  const columns = [...document.keys.shared, ...document.keys.structured.keys()]
    .map(key => toSnakeCase(key))
    .filter(column => present.has(column));
  if (columns.length === 0) return undefined;
  const [row] = await adapter.queryStatement<Record<string, unknown>>(
    sql`SELECT ${sql.join(
      columns.map(column => sql.identifier(column)),
      sql`, `
    )} FROM ${sql.identifier(document.entity.tableName)} WHERE ${sql.identifier("id")} = ${document.ref.entryId}`
  );
  return row;
}

/** One document to split, and what its drafts become. */
interface PlannedSplit {
  document: DocumentToSplit;
  split: SplitDrafts;
}

/**
 * Every document to split and what its drafts become, refused before any is split where two
 * languages changed one shared field in saves made at the same moment: nothing says which change
 * came later, so neither is kept on a guess. Refused too where a draft holds text inside a repeater
 * or group on a row or component instance with no id (`holdsUnkeyedText`), which no split can file
 * under its language. The count, the run and the dry run read this one plan.
 */
async function plannedSplits(
  context: UpgradeStepContext
): Promise<PlannedSplit[]> {
  const adapter = context.adapter as unknown as DrizzleAdapter;
  const { defaultLocale } = await siteLanguages(context);
  const planned: PlannedSplit[] = [];
  for (const document of await documentsToSplit(context)) {
    planned.push({
      document,
      split: splitDrafts(
        document,
        await liveRowOf(adapter, document),
        defaultLocale
      ),
    });
  }
  const tied = planned.flatMap(({ document, split }) =>
    split.ties.map(
      tie =>
        `the ${document.entity.kind} "${document.entity.slug}" entry ${document.ref.entryId} ` +
        `(${tie.field}, in ${tie.earlier} and ${tie.later})`
    )
  );
  const unkeyed = planned.flatMap(({ document, split }) =>
    split.unkeyed.length === 0
      ? []
      : [
          `the ${document.entity.kind} "${document.entity.slug}" entry ${document.ref.entryId} ` +
            `(${split.unkeyed.join(", ")})`,
        ]
  );
  if (unkeyed.length > 0) {
    throw new NextlyError({
      code: "NEXTLY_UPGRADE_LOCALISATION_UNRESOLVED",
      publicMessage:
        `Pending changes hold translated text on repeater rows or component instances with no id ` +
        `for ${unkeyed.join("; ")}, so that text cannot be kept by row for its language. ` +
        "Publish or discard these pending changes, then run `nextly migrate` again. " +
        NOTHING_CHANGED,
      logContext: { unkeyed },
    });
  }
  if (tied.length > 0) {
    throw new NextlyError({
      code: "NEXTLY_UPGRADE_LOCALISATION_UNRESOLVED",
      publicMessage:
        `Pending changes to one field were saved at the same moment for ${tied.join("; ")}, so ` +
        "which change came later cannot be told. Give the field the same value in those pending " +
        "changes, or discard one of them, then run `nextly migrate` again. " +
        NOTHING_CHANGED,
      logContext: { ties: tied },
    });
  }
  return planned;
}

/** How many documents keep a pending change whole. */
export async function documentsWithDraftsToSplit(
  context: UpgradeStepContext
): Promise<number> {
  return (await plannedSplits(context)).length;
}

/**
 * The languages (null for the shared part) whose draft a split leaves as stored: saved by part, and
 * holding just what the split keeps for it. Beside a draft kept whole, its row is not rewritten.
 */
function slotsLeftAsStored({
  document,
  split,
}: PlannedSplit): ReadonlySet<string | null> {
  return new Set(
    document.drafts
      .filter((draft: StoredDraft) => {
        const parts = partsFromStorage(
          draft.changedLocales,
          draft.sharedChanged
        );
        const kept =
          draft.locale === null
            ? split.shared
            : split.languages.get(draft.locale);
        return (
          isDeepStrictEqual(parts, draftSlotParts(draft.locale)) &&
          isDeepStrictEqual(snapshotRecord(draft.snapshot), kept)
        );
      })
      .map(draft => draft.locale)
  );
}

/** Split each document's whole-document drafts by part; how many documents were split. */
export async function splitDraftsByPart(
  context: UpgradeStepContext
): Promise<number> {
  const adapter = context.adapter as unknown as DrizzleAdapter;
  const planned = await plannedSplits(context);
  for (const plan of planned) {
    const { document, split } = plan;
    const asStored = slotsLeftAsStored(plan);
    // The latest author stays the drafts' author.
    const latest = [...document.drafts].sort(
      (a, b) => savedAt(b) - savedAt(a)
    )[0];
    const createdBy = latest?.createdBy ?? null;
    // One document at a time, all or nothing: its drafts replaced together.
    await adapter.transaction(async tx => {
      const repo = new VersionsRepository(tx);
      for (const draft of document.drafts) {
        if (asStored.has(draft.locale)) continue;
        await repo.deleteWorkingDraft(document.ref, draft.locale);
      }
      if (Object.keys(split.shared).length > 0 && !asStored.has(null)) {
        await repo.upsertWorkingDraft({
          ref: document.ref,
          locale: null,
          snapshot: split.shared,
          createdBy,
          parts: SHARED_PART_ALONE,
        });
      }
      for (const [locale, values] of split.languages) {
        if (asStored.has(locale)) continue;
        await repo.upsertWorkingDraft({
          ref: document.ref,
          locale,
          snapshot: values,
          createdBy,
          parts: { locales: [locale], shared: false },
        });
      }
    });
  }
  return planned.length;
}

/** What the dry run lists of the split: each document, and each conflict with its winner. */
export async function draftsSplitReport(
  context: UpgradeStepContext
): Promise<UpgradeReport> {
  const report: UpgradeReport = { move: [], conflicts: [], check: [] };
  for (const { document, split } of await plannedSplits(context)) {
    const { entity, ref } = document;
    const named = `the ${entity.kind} "${entity.slug}" entry ${ref.entryId}`;
    const shared = Object.keys(split.shared);
    report.move.push(
      `${named}: its pending changes kept by part` +
        (shared.length > 0 ? `, ${shared.join(", ")} to the shared draft` : "")
    );
    for (const conflict of split.conflicts) {
      report.conflicts.push(
        `${named}: ${conflict.field} changed in ${conflict.earlier} and ${conflict.later}; the later save (${conflict.later}) is kept`
      );
      report.check.push(
        `${named}: the shared ${conflict.field} now holds the ${conflict.later} change`
      );
    }
  }
  return report;
}
