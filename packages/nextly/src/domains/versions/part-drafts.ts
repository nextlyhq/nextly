/**
 * A document's pending changes, kept by part, under per-language storage.
 *
 * A document has a shared part (its shared fields) and one part per language
 * (that language's translatable fields), each with a published state and a
 * draft. The published shared part is the main row and a language's published
 * part is its `_locales` row; the drafts live in `nextly_versions` as working
 * drafts:
 * - the SHARED draft is the one keyed by no language, and holds shared values
 *   only. That it exists is what "shared changes pending" means;
 * - a LANGUAGE's draft is keyed by its code, and holds that language's
 *   translatable values and components only.
 *
 * So an edit to a shared field reaches every language from one draft, and an
 * edit to one language's text reaches no other. Every write, read and promote
 * that holds or shows a pending change keeps the whole-document shape it
 * always had: it reads one document assembled from the live one and both
 * drafts ({@link combinedDraft}), and a write splits the document it built
 * back into the two drafts ({@link storePartDrafts}). Which field belongs to
 * which part is answered here alone ({@link partKeysOf}).
 *
 * Only under per-language storage ({@link draftsKeptByPart}): without it a
 * document keeps one draft per slot holding the whole document, as before.
 *
 * @module domains/versions/part-drafts
 */

import { randomUUID } from "node:crypto";

import { isServicesRegistered } from "../../di/service-access";
import { addressableFields } from "../../shared/addressable-fields";
import { idForKind } from "../../shared/lib/id-for-kind";
import { isPlainObject } from "../../shared/lib/plain-copy";
import { isUuid } from "../collections/services/collection-id";
import { SYSTEM_TEXT_FIELD_NAMES } from "../collections/system-text-fields";
import {
  instanceHeld,
  isAnother,
  isStoredOne,
  namesNoInstance,
  withUnnamedFromLive,
} from "../field-groups/one-instance";
import { refuseRepeatedInstanceIds } from "../field-groups/repeated-instance-ids";
import { newRowsOf } from "../field-groups/row-standing";
import { extractFieldGroupReferences } from "../field-groups/storage/field-group-field-type";
import { readFieldGroupType } from "../field-groups/storage/field-group-type-key";
import {
  heldOverlayOf,
  heldOverlayOn,
  heldOverlayWhole,
  withHeldElsewhere,
} from "../i18n/held-text";
import { perLanguageFieldNames } from "../i18n/per-language-fields";
import {
  perLanguageStorageEnabled,
  storesPerLanguage,
} from "../i18n/per-language-storage";
import {
  assembleSharedStructure,
  componentStructureShape,
  type ComponentFieldsOf,
  overlayOver,
  placesComponent,
  holdsInstances,
  rowKeys,
  sameShare,
  sameStructure,
  sharedStructureShape,
  splitSharedStructure,
  type SharedStructureShape,
  type StructuredField,
  writesWhereNoGroupIs,
} from "../i18n/shared-structure";
import {
  translatedAsStored,
  translationColumnsOf,
} from "../i18n/translated-as-stored";

import { SHARED_PART_ALONE, type ChangedParts } from "./changed-parts";
import {
  keepingLeftOver,
  leftOverFields,
  withoutLeftOver,
} from "./left-over-text";
import type {
  VersionRef,
  VersionRow,
  VersionsRepository,
} from "./versions-repository";

/** The slot of a document's shared draft: no language. */
export const SHARED_DRAFT_SLOT = null;

/**
 * Whether drafts are kept by part. The site's per-language storage choice,
 * not an entity's own `localized`: with it off every path runs as before.
 */
export function draftsKeptByPart(): boolean {
  return perLanguageStorageEnabled();
}

/** Which of a document's top-level keys each part holds. */
export interface PartKeys {
  /** Translatable fields, and every component field. */
  readonly language: ReadonlySet<string>;
  /** Every other declared field. */
  readonly shared: ReadonlySet<string>;
  /**
   * The fields both parts hold a share of: a repeater or group keeping one structure across
   * languages, by name, with what it translates inside. Its structure (rows, their ids and order,
   * its shared values) is the shared part's; the text inside, keyed by row id, is each language's.
   * In neither set above.
   */
  readonly structured: ReadonlyMap<string, SharedStructureShape>;
  /**
   * Of `structured`, those storage splits the same way: each field group, whose rows are its own,
   * and each container the translations table splits (`translationColumnsOf`), a top-level one. A
   * container laid out in a group with no name is in `structured` as a held change records it, but
   * is stored whole on the shared row, its text every language's; a judgement of what a change
   * shows another language reads it whole (`sharedChangeIn`). Every one of `structured` where
   * absent.
   */
  readonly splitAsStored?: ReadonlySet<string>;
}

/** What {@link partKeysOf} reads of a field: a container's own fields included. */
type PartField = StructuredField;

/** Whether a field `addressableFields` reached is one stored under a name. */
function isNamedPartField(
  field: unknown
): field is PartField & { name: string } {
  if (typeof field !== "object" || field === null) return false;
  const { name } = field as { name?: unknown };
  return typeof name === "string" && name.length > 0;
}

/**
 * Which keys of a document with `fields` belong to a language and which are
 * shared. Under per-language storage every entity keeps its translatable
 * values per language, so they are classified as an entity that stores per
 * language; a component field belongs to the language where its component is
 * kept per language, as under per-language storage every one is
 * (`storesPerLanguage`), and a component kept whole is the shared part's, its
 * text included.
 *
 * The parts follow storage: the fields the translations table is built with a
 * column for (`translatedAsStored`), so a held value is promoted to where it is
 * stored. A named group or repeater is stored whole on the shared row, a
 * component inside it included, so its key is shared, and so is a relation
 * kept in a junction, whatever it declares.
 *
 * The keys are the fields addressable at the document's top level: an unnamed
 * group stores its children there, on the shared row, as the translations
 * table holds none of them, so each is a key of the shared part, and none is
 * left out of both drafts.
 *
 * A repeater or group of a translated document that translates values inside
 * keeps one structure across languages, and is held by both parts
 * (`structured`): its structure by the shared part, its text by each language.
 * So does a component field: its instances, their order and their shared
 * values are the shared part's, their text each language's by instance id; a
 * component holding no text at all is the shared part's alone. Its fields are
 * read from the components registry (`components`, else the running site's),
 * the same answer every path that stores, reads or publishes a draft gets. A
 * component whose fields cannot be read stays whole in the language part.
 *
 * `translated: false` classifies a document whose own fields are stored on
 * its shared row alone (it keeps no translations of its own): only its
 * components, kept per language whatever their parent, are a language's.
 */
export async function partKeysOf(
  fields: readonly PartField[],
  options: {
    translated?: boolean;
    /** Each component's fields, by slug; the running site's registry when left out. */
    components?: ComponentFieldsOf;
    /**
     * Whether a component keeps its values per language, by slug, as its storage keeps them
     * (`storesPerLanguage`): the running site's registry when left out, and every component where
     * neither tells, as under per-language storage every component does.
     */
    componentKeptPerLanguage?: (slug: string) => boolean;
    /**
     * The caller's transaction handle (`tx.getDrizzle()`), for a caller holding one: the registry
     * is read on it, never on a second connection that cannot see its writes.
     */
    executor?: unknown;
  } = {}
): Promise<PartKeys> {
  const reached: readonly unknown[] = addressableFields(fields);
  const named = reached.filter(isNamedPartField);
  const componentFields = named.filter(field => {
    const { single, many } = extractFieldGroupReferences(field);
    return single !== undefined || many !== undefined;
  });
  // The fields that need a component's fields to be read: a component field, and a repeater or
  // group placing one inside its rows.
  const needingComponents = named.filter(
    field => componentFields.includes(field) || placesComponent(field)
  );
  const registry =
    options.translated === false ||
    needingComponents.length === 0 ||
    (options.components !== undefined &&
      options.componentKeptPerLanguage !== undefined)
      ? undefined
      : await registryComponents(needingComponents, options.executor);
  const componentsOf = options.components ?? registry?.fieldsOf;
  // Kept per language as each component's storage keeps it, the one answer every judgement of a
  // translated value reads: under per-language storage every component, otherwise a translated
  // one alone, whose text then is each language's while a shared component's is every one's.
  const keptPerLanguage =
    options.componentKeptPerLanguage ?? registry?.keptPerLanguage;
  const language = await perLanguageFieldNames(
    named,
    new Set(
      options.translated === false
        ? []
        : // Read off the top-level fields, as the translations table is built from them.
          translatedAsStored(translationColumnsOf(fields), fields).whole
    ),
    slug => Promise.resolve(keptPerLanguage ? keptPerLanguage(slug) : true),
    // Through each component's fields, so a component keeping its values whole that places one
    // kept per language is told by the one inside, as its storage keeps it.
    readingFieldsOf(componentsOf)
  );
  // The system `title` and `slug` are stored on the shared row and left out
  // of the stored field list; a declared one is classified as declared.
  const declared = new Set(named.map(field => field.name));
  const system = SYSTEM_TEXT_FIELD_NAMES.filter(name => !declared.has(name));
  const { structured, sharedComponents } =
    options.translated === false
      ? {
          structured: new Map<string, SharedStructureShape>(),
          sharedComponents: [],
        }
      : structuredParts(named, {
          componentFields,
          language,
          componentsOf,
          keptPerLanguage,
        });
  for (const name of [...structured.keys(), ...sharedComponents]) {
    language.delete(name);
  }
  // The containers the translations table splits into a shared structure and each language's
  // text: its top-level ones. Field groups keep their own rows wherever they sit.
  const tableSplits = new Set(
    translationColumnsOf(fields)
      .filter(ref => ref.sharedStructure === true)
      .map(ref => ref.name)
  );
  const fieldGroupNames = new Set(componentFields.map(field => field.name));
  return {
    splitAsStored: new Set(
      [...structured.keys()].filter(
        name => fieldGroupNames.has(name) || tableSplits.has(name)
      )
    ),
    language,
    shared: new Set([
      ...named
        .map(field => field.name)
        .filter(name => !language.has(name) && !structured.has(name)),
      ...system,
    ]),
    structured,
  };
}

/** `componentsOf` as {@link perLanguageFieldNames} reads a component's fields; none without it. */
function readingFieldsOf(
  componentsOf: ComponentFieldsOf | undefined
): ((slug: string) => Promise<readonly PartField[] | null>) | undefined {
  return componentsOf
    ? slug => Promise.resolve(componentsOf(slug) ?? null)
    : undefined;
}

/**
 * The fields both parts hold a share of, by the same shape the storage splits each one's value by,
 * so a held value is split where its live one is stored; and the component fields whose fields
 * were read and hold no text, the shared part's alone.
 */
function structuredParts(
  named: readonly (PartField & { name: string })[],
  of: PartsOf
): {
  structured: Map<string, SharedStructureShape>;
  sharedComponents: string[];
} {
  const structured = new Map<string, SharedStructureShape>();
  const sharedComponents: string[] = [];
  for (const field of named) {
    const part = structuredPartOf(field, of);
    if (part === "shared component") sharedComponents.push(field.name);
    else if (part !== undefined) structured.set(field.name, part);
  }
  return { structured, sharedComponents };
}

/** What {@link structuredParts} reads each field by. */
interface PartsOf {
  componentFields: readonly PartField[];
  language: ReadonlySet<string>;
  componentsOf: ComponentFieldsOf | undefined;
  keptPerLanguage: ((slug: string) => boolean) | undefined;
}

/**
 * One field's share of {@link structuredParts}: the shape both parts hold it by, a component field
 * whose fields hold no text (`"shared component"`), or neither.
 */
function structuredPartOf(
  field: PartField & { name: string },
  of: PartsOf
): SharedStructureShape | "shared component" | undefined {
  const { componentsOf, language } = of;
  if (componentsOf && of.componentFields.includes(field)) {
    // A component kept whole, placing none kept per language, is the shared part's, its text
    // included.
    if (!language.has(field.name) || !componentReadable(field, componentsOf)) {
      return undefined;
    }
    // Read as each component's storage keeps it: a component kept whole holds its own text on its
    // one row, and only one placed in it keeps text per language.
    return (
      componentStructureShape(
        field,
        componentsOf,
        undefined,
        true,
        of.keptPerLanguage
      ) ?? "shared component"
    );
  }
  if (language.has(field.name)) return undefined;
  return sharedStructureShape(field, componentsOf) ?? undefined;
}

/**
 * The running site's components, by slug, for the component fields of a document: read from its
 * registry once the site's services are up, every component they place in turn. Nothing before,
 * as in a unit run with no site: each component then stays whole in the language part.
 */
async function registryComponents(
  fields: readonly PartField[],
  executor: unknown
): Promise<
  | {
      fieldsOf: ComponentFieldsOf;
      /** Whether a component keeps its values per language (`storesPerLanguage`). */
      keptPerLanguage: (slug: string) => boolean;
    }
  | undefined
> {
  if (!isServicesRegistered()) return undefined;
  const { resolveComponentSchemas } = await import("./restore-version");
  const schemas = await resolveComponentSchemas(
    fields as Parameters<typeof resolveComponentSchemas>[0],
    executor
  );
  return {
    fieldsOf: slug => {
      const schema = schemas.get(slug);
      return schema?.resolved === false ? undefined : schema?.fields;
    },
    // A component the registry cannot tell is taken as kept per language, as it always was.
    keptPerLanguage: slug => {
      const schema = schemas.get(slug);
      return schema === undefined || storesPerLanguage(schema);
    },
  };
}

/** Whether every component `field` places has fields to read. */
function componentReadable(
  field: PartField,
  componentsOf: ComponentFieldsOf
): boolean {
  const { single, many } = extractFieldGroupReferences(field);
  const slugs = many ?? (single === undefined ? [] : [single]);
  return (
    slugs.length > 0 && slugs.every(slug => componentsOf(slug) !== undefined)
  );
}

/** A part draft's stored values, as an object. */
function valuesOf(row: VersionRow | undefined): Record<string, unknown> {
  if (!row) return {};
  const snapshot =
    typeof row.snapshot === "string"
      ? (JSON.parse(row.snapshot) as unknown)
      : row.snapshot;
  return typeof snapshot === "object" && snapshot !== null
    ? (snapshot as Record<string, unknown>)
    : {};
}

/** The drafts a document holds for one language: its shared one and that language's. */
export interface PartDrafts {
  readonly shared?: VersionRow;
  readonly language?: VersionRow;
}

/** Whether either part holds a pending change. */
export function holdsPendingChange(parts: PartDrafts): boolean {
  return parts.shared !== undefined || parts.language !== undefined;
}

/**
 * The parts a language's promote carries: its own draft, and the shared draft
 * only when the promote publishes. An unpublish puts nothing live, so the
 * shared changes stay pending for every language still published.
 */
export function partsPromoted(
  parts: PartDrafts,
  publishes: boolean
): PartDrafts {
  return publishes ? parts : { language: parts.language };
}

/** Whether a save that set the keys `touched` changed `part`'s. */
function touchesPart(
  touched: ReadonlySet<string>,
  part: ReadonlySet<string>
): boolean {
  return [...touched].some(key => part.has(key));
}

/** A save's document before and after it, which a held share is judged by. */
export interface SaveValues {
  /** The document the save replaced: its pending change over the live one, or the live one. */
  readonly before: Record<string, unknown>;
  /** The document after the save. */
  readonly after: Record<string, unknown>;
}

/**
 * Which shares of the structured fields a save set it changed: the shared part where a
 * structure changed (a row added, removed or moved, or a shared value inside), the language
 * where the text inside did. Judged on the values, since one key holds both: a save that sets the
 * field in one language sends both shares, and changed only one. Without the values, each field
 * set counts as changing both.
 */
function structuredSharesChanged(
  touched: ReadonlySet<string>,
  keys: PartKeys,
  values: SaveValues | undefined
): { shared: boolean; language: boolean } {
  let shared = false;
  let language = false;
  for (const [name, shape] of keys.structured) {
    if (!touched.has(name)) continue;
    if (!values) return { shared: true, language: true };
    const before = splitSharedStructure(values.before[name], shape);
    const after = splitSharedStructure(values.after[name], shape);
    // No instance reads as an empty list and is sent as nothing: the same, where one is held.
    const held = (structure: unknown) =>
      shape.kind === "group" ? instanceHeld(structure) : structure;
    // A structure coming to be, or going, is a change of the shared part (`sameStructure`), and so
    // is text written in a group inside that nothing was held of, which it is laid on.
    shared ||=
      !sameStructure(held(before.structure), held(after.structure)) ||
      writesWhereNoGroupIs(before.structure, after.overlay, shape);
    language ||= !sameShare(before.overlay ?? {}, after.overlay ?? {});
  }
  return { shared, language };
}

/**
 * The parts a write in `locale` that set the keys `touched` changed, as its
 * version records them: the language where the write set one of the
 * language's keys (a translated value or a component) or, `statusWritten`,
 * the language's own status, so a publish by status alone still names its
 * language; and the shared part where it set a shared key or,
 * `documentStatusWritten`, the document's own status, which every language
 * shows. A write that set only shared values names no language, though the
 * language's values are in the snapshot it records.
 *
 * A structured field the write set changed the shared part where its structure
 * changed and the language where its text did (`values`, the document before
 * and after the write).
 *
 * A write under no language is a write of a document kept as one part, which
 * is its shared part.
 */
export function partsWritten(write: {
  locale: string | null;
  touched: ReadonlySet<string>;
  keys: PartKeys;
  values?: SaveValues;
  statusWritten?: boolean;
  documentStatusWritten?: boolean;
}): ChangedParts {
  if (write.locale === null) return SHARED_PART_ALONE;
  const structured = structuredSharesChanged(
    write.touched,
    write.keys,
    write.values
  );
  const language =
    write.statusWritten === true ||
    structured.language ||
    touchesPart(write.touched, write.keys.language);
  return {
    locales: language ? [write.locale] : [],
    shared:
      write.documentStatusWritten === true ||
      structured.shared ||
      touchesPart(write.touched, write.keys.shared),
  };
}

/**
 * The parts a working draft kept under `slot` holds, which its row records.
 * The shared draft holds the shared part. Kept by part, a language's draft
 * holds that language alone; otherwise it holds the whole document in that
 * language, its shared values included.
 */
export function draftSlotParts(slot: string | null): ChangedParts {
  if (slot === SHARED_DRAFT_SLOT) return SHARED_PART_ALONE;
  return { locales: [slot], shared: !draftsKeptByPart() };
}

/**
 * The translated keys a held save names to its history when it changed the
 * shared part, else `null`. The shared draft it changed goes live with any
 * language's publish, so every language's review is judged on the shared
 * values the save holds, as an in-place save's is.
 */
export function translatedWhenSharedChanged(
  touched: ReadonlySet<string>,
  keys: PartKeys,
  values?: SaveValues
): string[] | null {
  return touchesPart(touched, keys.shared) ||
    structuredSharesChanged(touched, keys, values).shared
    ? [...keys.language, ...keys.structured.keys()]
    : null;
}

/**
 * The shared draft and `locale`'s draft of a document, read one after the
 * other on the caller's handle, so a transaction reads both on its connection.
 */
export async function findPartDrafts(
  repo: VersionsRepository,
  ref: VersionRef,
  locale: string | null
): Promise<PartDrafts> {
  const shared = await repo.findWorkingDraft(ref, SHARED_DRAFT_SLOT);
  const language =
    locale === SHARED_DRAFT_SLOT
      ? undefined
      : await repo.findWorkingDraft(ref, locale);
  return { shared, language };
}

/**
 * `live`, the document in one language, as its editors are shown it: with the
 * pending change it holds in that language laid over it, where it holds one.
 * Asked only where a read shows that change (`resolveDraftOverlay`), in the
 * language slot that rule names; the caller asks it first.
 *
 * With `sharedPart: false`, kept by part, only the language's own part is laid
 * over it, as a promote that puts nothing live carries it (`partsPromoted`): the
 * document a save taking its language down writes, the shared part left held.
 */
export async function withPendingChange(
  repo: VersionsRepository,
  ref: VersionRef,
  locale: string | null,
  live: Record<string, unknown>,
  fields: readonly PartField[],
  executor?: unknown,
  options: { sharedPart?: boolean } = {}
): Promise<Record<string, unknown>> {
  if (!draftsKeptByPart() || locale === SHARED_DRAFT_SLOT) {
    const draft = await repo.findWorkingDraft(ref, locale);
    return draft ? { ...live, ...valuesOf(draft) } : live;
  }
  const found = await findPartDrafts(repo, ref, locale);
  const parts =
    options.sharedPart === false ? partsPromoted(found, false) : found;
  if (!holdsPendingChange(parts)) return live;
  const keys = await partKeysOf(fields, { executor });
  return combinedDraft(live, parts, { keys, live });
}

/**
 * Whether a save naming `status` takes its language down: a status other than published, for a
 * language whose own status is published. Such a save is never held, since a shared change made
 * in it is refused, so it writes the language's own held part over the live document and leaves
 * the shared part held for the languages still live. The language's status is read only for a
 * save that names such a status.
 */
export async function takesItsLanguageDown(
  status: unknown,
  languageStatus: () => Promise<unknown>
): Promise<boolean> {
  if (typeof status !== "string" || status === "published") return false;
  return (await languageStatus()) === "published";
}

/** Where {@link combinedDraft} finds what a structured field's drafts leave out. */
export interface StructureSource {
  /** The document's part keys, whose `structured` fields the drafts hold a share of. */
  readonly keys: PartKeys;
  /** The live document in the drafts' language. */
  readonly live: Record<string, unknown>;
}

/**
 * The document the drafts describe in one language: `base` with the shared
 * draft's values laid over it, then the language draft's. A draft holds only
 * its part's keys, so neither can overwrite the other's.
 *
 * A structured field either draft holds is put back together: the shared
 * draft's structure, else the live one, with each row's text from the
 * language draft, else as live (`source`). So a reorder held in the shared
 * draft keeps each language's text on its rows, and a translation held in a
 * language's draft is laid on the live structure, never on a copy of its own.
 *
 * Pass the live document as `base` for a whole document, or `{}` for only
 * what the drafts change: a promote writes no more than that. A reader with
 * no live document to hand passes `{}` as `source.live`: a structured field
 * only a language's draft holds is then left out.
 */
export function combinedDraft(
  base: Record<string, unknown>,
  parts: PartDrafts,
  source: StructureSource
): Record<string, unknown> {
  return combinedValues(
    base,
    valuesOf(parts.shared),
    valuesOf(parts.language),
    source
  );
}

/**
 * A shared change as one language is shown it once a publish writes it: the change's shared
 * values, and each structured field it holds by its structure alone, under that language's own
 * live text (`source.live`), as {@link combinedDraft} lays a shared draft. What a field rule asked
 * in that language judges, whichever way the change is kept: a shared draft holds structure
 * alone, and a language's whole change holds its own text as well, which is not this language's.
 */
export function sharedChangeIn(
  change: Readonly<Record<string, unknown>>,
  source: StructureSource
): Record<string, unknown> {
  // As storage keeps each field: a container stored whole on the shared row is shown whole, its
  // text included, never laid over with the language's older text (`keysAsStored`).
  const stored = { ...source, keys: keysAsStored(source.keys) };
  const structureOnly = Object.fromEntries(
    Object.entries(change).map(([name, value]) => {
      const shape = stored.keys.structured.get(name);
      return [
        name,
        shape ? splitSharedStructure(value, shape).structure : value,
      ];
    })
  );
  return combinedValues({}, structureOnly, {}, stored);
}

/**
 * `keys` as storage keeps each field (`splitAsStored`): a container in `structured` that storage
 * keeps whole on the shared row is the shared part's, its text with it. `keys` itself where
 * storage splits every one.
 */
function keysAsStored(keys: PartKeys): PartKeys {
  const split = keys.splitAsStored;
  if (split === undefined) return keys;
  const whole = [...keys.structured.keys()].filter(name => !split.has(name));
  if (whole.length === 0) return keys;
  return {
    ...keys,
    structured: new Map(
      [...keys.structured].filter(([name]) => split.has(name))
    ),
    shared: new Set([...keys.shared, ...whole]),
  };
}

/** {@link combinedDraft} of each part's values, already read. */
function combinedValues(
  base: Record<string, unknown>,
  sharedValues: Record<string, unknown>,
  language: Record<string, unknown>,
  source: StructureSource
): Record<string, unknown> {
  const shared = withoutLeftOver(sharedValues, source.keys.structured);
  const combined: Record<string, unknown> = {
    ...base,
    ...shared,
    ...language,
  };
  for (const [name, shape] of source.keys.structured) {
    const inShared = Object.hasOwn(shared, name);
    const inLanguage = Object.hasOwn(language, name);
    if (!inShared && !inLanguage) continue;
    const live = splitSharedStructure(source.live[name], shape);
    const { structure, text } = heldOver(
      inShared ? shared[name] : live.structure,
      live,
      shape
    );
    // A language's text with no structure to lay it on is no value of the
    // field: left out, so a reader shows the field as stored.
    if (structure === undefined) {
      delete combined[name];
      continue;
    }
    combined[name] = textLaidOn(
      name,
      { structure, text },
      inLanguage ? { held: language[name] } : undefined,
      source.live,
      shape
    );
  }
  return combined;
}

/**
 * A structured field's value: `structure`, as a waiting change holds it, with the language's held
 * text (`language`, where its draft holds the field) over `text`, the live text that belongs on it.
 */
function textLaidOn(
  name: string,
  { structure, text }: { structure: unknown; text: unknown },
  language: { held: unknown } | undefined,
  live: Record<string, unknown>,
  shape: SharedStructureShape
): unknown {
  // A language's held text keeps each instance's under its id: only the text written for the
  // instance this structure holds is laid on it (`heldOverlayOn`).
  const held =
    language === undefined
      ? undefined
      : heldOverlayOn(language.held, structure, shape);
  // The language lays text on the field only where it holds some for what the field holds. A
  // group's text held for another instance alone (one the shared part put this one in place of)
  // is none of this one's: the field reads as the shared part alone gives it, as for a language
  // holding no text of the field at all.
  const laysText =
    language !== undefined && !(shape.kind === "group" && holdsNoText(held));
  // The language's held text over its live text: a text the draft holds,
  // a cleared one included, is the draft's; any other is as live.
  return assembleSharedStructure(
    structure,
    [laysText ? overlayOver(held, text, shape) : text],
    shape,
    // Where a language's text is laid on the field, a new row's text no part holds stays unset,
    // as a change kept whole holds it: its save fills a default there. The shared part on its
    // own carries no language's text, and its new rows keep `null` for each, as before: unset,
    // a row holding nothing but its kind would read as no row at all, and the text its language
    // holds would lose the row it belongs on. A stored row reads as today, its live text or
    // `null`; so does every row for a reader with no live document to hand.
    laysText && Object.hasOwn(live, name)
      ? newRowsOf(name, live[name], shape)
      : undefined
  );
}

/** Whether a language's text laid on one instance holds nothing: no text, not even a cleared one. */
function holdsNoText(level: unknown): boolean {
  return isPlainObject(level) && Object.keys(level).length === 0;
}

/**
 * A structured field's structure as a waiting change holds it over the live one, and the live text
 * that belongs on it. One instance of a field group takes each value the change does not name from
 * the live one; an instance the change put in its place takes nothing of it, its text included.
 */
function heldOver(
  structure: unknown,
  live: ReturnType<typeof splitSharedStructure>,
  shape: SharedStructureShape
): { structure: unknown; text: unknown } {
  if (shape.kind !== "group") {
    return {
      structure,
      text: liveTextOnHeld(live.overlay, structure, live.structure, shape),
    };
  }
  return {
    // An ordinary group is shown as the change holds it: it is no instance to fill from live's.
    structure: holdsInstances(shape)
      ? withUnnamedFromLive(structure, live.structure)
      : structure,
    text: liveTextOnHeld(live.overlay, structure, live.structure, shape),
  };
}

/**
 * The live text of a container that belongs on the structure a waiting change holds: at every
 * depth, an instance of a field group holding one that the change put another in place of takes
 * none of the live one's text (`isAnother`), a row of a list takes its own by its id, and
 * everything else is laid as live. So the text of an instance taken out, inside another field
 * group or a row too, never lands on the one put in its place.
 */
function liveTextOnHeld(
  overlay: unknown,
  held: unknown,
  live: unknown,
  shape: SharedStructureShape
): unknown {
  if (!isPlainObject(overlay)) return overlay;
  if (shape.kind === "group") {
    if (holdsInstances(shape) && isAnother(held, live)) return undefined;
    return liveLevelOnHeld(
      overlay,
      instanceHeld(held),
      instanceHeld(live),
      shape
    );
  }
  const heldRows = keyedById(held);
  const liveRows = keyedById(live);
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(overlay)) {
    const heldRow = heldRows.get(key);
    const liveRow = liveRows.get(key);
    // A field group's row of another kind under the live one's id takes none of its text either.
    if (holdsInstances(shape) && isAnother(heldRow, liveRow)) continue;
    out[key] = isPlainObject(entry)
      ? liveLevelOnHeld(entry, heldRow, liveRow, shape)
      : entry;
  }
  return out;
}

/** {@link liveTextOnHeld} for one row's (or one instance's) entry: its containers in turn. */
function liveLevelOnHeld(
  entry: Record<string, unknown>,
  held: unknown,
  live: unknown,
  shape: SharedStructureShape
): Record<string, unknown> {
  const heldLevel = isPlainObject(held) ? held : {};
  const liveLevel = isPlainObject(live) ? live : {};
  const out: Record<string, unknown> = { ...entry };
  for (const [name, inner] of Object.entries(shape.inner)) {
    if (!Object.hasOwn(out, name)) continue;
    const kept = liveTextOnHeld(
      out[name],
      heldLevel[name],
      liveLevel[name],
      inner
    );
    if (kept === undefined) delete out[name];
    else out[name] = kept;
  }
  return out;
}

/** A list's rows by their key; none for a value that is no list. */
function keyedById(value: unknown): Map<string, unknown> {
  const rows = new Map<string, unknown>();
  if (!Array.isArray(value)) return rows;
  const keys = rowKeys(value);
  value.forEach((row, index) => {
    const key = keys[index];
    if (key !== undefined) rows.set(key, row);
  });
  return rows;
}

/** `document`'s values of the keys in `keys`. */
function pick(
  document: Record<string, unknown>,
  keys: ReadonlySet<string>
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(document).filter(([key]) => keys.has(key))
  );
}

/**
 * `document`'s share of each structured field it holds, as `share` takes it from the field's split
 * value: a field `share` answers nothing for is left out.
 */
function sharesOf(
  document: Record<string, unknown>,
  keys: PartKeys,
  share: (
    split: ReturnType<typeof splitSharedStructure>,
    shape: SharedStructureShape,
    name: string
  ) => { value: unknown } | undefined
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [name, shape] of keys.structured) {
    if (!Object.hasOwn(document, name)) continue;
    const taken = share(
      splitSharedStructure(document[name], shape),
      shape,
      name
    );
    if (taken !== undefined) out[name] = taken.value;
  }
  return out;
}

/**
 * `document`'s structure of its structured fields, the shared part's share. A value the field
 * cannot split (none, or cleared) is the structure's alone.
 */
function structureShares(
  document: Record<string, unknown>,
  keys: PartKeys
): Record<string, unknown> {
  return sharesOf(document, keys, split => ({ value: split.structure }));
}

/**
 * `document`'s text of its structured fields as a language's held draft keeps it: each instance of
 * a field group holding one keyed by its id, as a list's rows are (`heldOverlayOf`), so a publish
 * lays it only on that instance. Text the language's draft `before` held for an instance the
 * shared part has since put another in place of is kept beside it (`withHeldElsewhere`): the
 * language's until it publishes or discards, laid on nothing meanwhile. `replaced` is the document
 * the save replaced, which tells what of the text the save changed.
 */
function heldTextShares(
  document: Record<string, unknown>,
  keys: PartKeys,
  before: Record<string, unknown>,
  replaced: Record<string, unknown>
): Record<string, unknown> {
  return sharesOf(document, keys, (split, shape, name) => {
    const was = splitSharedStructure(replaced[name], shape);
    const held = withHeldElsewhere(
      heldOverlayOf(split.overlay, split.structure, shape),
      before[name],
      split.structure,
      shape,
      heldOverlayOf(was.overlay, was.structure, shape)
    );
    return held === undefined ? undefined : { value: held };
  });
}

/**
 * `document` with an id on each instance of a field-group list placed on the document that names
 * none of its own. A list naming one id on two of its instances is refused (`refuseRepeatedInstanceIds`).
 *
 * A held change is split by row id: each instance's structure to the shared part, its text to the
 * language's, keyed by that id (`splitSharedStructure`). An instance with no id has no key to keep
 * its text by, so it stayed whole in the shared part, whose text no reader or publish takes, and
 * went live empty. Such an instance matches no stored row, so the save writes it as a new one
 * (`rowStanding`): giving it a fresh id here keeps its text the language's, paired with its
 * structure in both parts, as an instance the editor sent with an id of its own.
 *
 * Only these instances. A repeater's rows are given ids by the write's own rule before this
 * (`assignRepeaterRowIds`), which pairs an unchanged row with the stored one rather than calling
 * it new, and so are rows and instances held inside a field group, by its own table's write. One
 * instance of a field group (a group, not a list) keeps its text by field name and needs none.
 *
 * Called once on the held document, before it is recorded, answered or split, so every copy of the
 * save carries the same ids.
 *
 * Where drafts are kept by part, one instance of a field group (a field holding one, not a list)
 * held with no id is named too, since a language's held text is kept by its instance's UUID
 * (`heldOverlayOf`): the id of the instance `before` (the held document the save replaced) holds
 * for the field where it is that instance (`isStoredOne`: of its field group, under no id), and a
 * new one where it is put in its place, so its text is never laid on another. One sent under a
 * name of a client's own, or under the stored id of another field group's instance, takes a UUID
 * of its own (`withInstanceId`).
 */
export function withRowIds(
  document: Record<string, unknown>,
  fields: readonly PartField[],
  newId: () => string = randomUUID,
  before: Record<string, unknown> = {},
  /**
   * The live document, where it is not `before` (a held change saved again): an instance held
   * with no id that is not the one `before` holds, but is of the live instance's field group, is
   * the live instance, as a publish of the change pairs it.
   */
  live: Record<string, unknown> = before
): Record<string, unknown> {
  let out = document;
  // Read as `unknown`, as `partKeysOf` reads them, so the guard narrows each to a field
  // stored under a name. The walk already returns only those, a field with no name being one that
  // lays out others, which it descends through; the guard says so to the type checker as well.
  const reached: readonly unknown[] = addressableFields(fields);
  const named = reached.filter(isNamedPartField);
  for (const field of named) {
    const value = withInstancesNamed(
      field,
      document[field.name],
      { before: before[field.name], live: live[field.name] },
      newId,
      // What an id derived for the field's instance is the document's and the field's own by.
      `${documentKey(document.id)}\u0000${field.name}`
    );
    if (value === document[field.name]) continue;
    if (out === document) out = { ...document };
    out[field.name] = value;
  }
  return out;
}

/** A document's id as text, for an id derived from it; none where it holds none. */
function documentKey(id: unknown): string {
  return typeof id === "string" || typeof id === "number" ? String(id) : "";
}

/**
 * A field's value in {@link withRowIds}: a field-group field's instances each named by an id,
 * a list's and a field holding one alike; any other field's value as it is.
 */
function withInstancesNamed(
  field: PartField & { name: string },
  value: unknown,
  stored: { before: unknown; live: unknown },
  newId: () => string,
  scope: string
): unknown {
  // A field naming one field group or several.
  const { single, many } = extractFieldGroupReferences(field);
  if (single === undefined && many === undefined) return value;
  if ((field as { repeatable?: unknown }).repeatable === true) {
    return withListIds(value, field.name, newId);
  }
  // One instance is named only where a language's text is kept apart from the structure, by the
  // instance's id. Kept whole, each language's draft names it alone, and two languages naming one
  // new instance differently would hold two.
  return draftsKeptByPart()
    ? withInstanceId(value, stored, newId, many !== undefined, scope)
    : value;
}

/** A field-group list's rows with an id on each that names none of its own. */
function withListIds(
  rows: unknown,
  name: string,
  newId: () => string
): unknown {
  if (!Array.isArray(rows)) return rows;
  // One id on two instances is refused, not given out again: see `refuseRepeatedInstanceIds`.
  refuseRepeatedInstanceIds(rows, name);
  const ids = rowKeys(rows);
  if (ids.every(key => key !== undefined)) return rows;
  return rows.map((row, index) =>
    isPlainObject(row) && ids[index] === undefined
      ? { ...row, id: newId() }
      : row
  );
}

/**
 * Store `document`, the whole document after a held save in `locale`, as its
 * two drafts, on the caller's handle: its shared values in the shared draft
 * and its language values in `locale`'s draft. A structured field is split
 * between them: its structure in the shared draft, its text in the language's.
 *
 * A part's draft is written only once a save has changed that part: when it
 * already holds a draft, or when this save touched one of its keys, or changed
 * its share of a structured field (judged against `before`, the document the
 * save replaced). So an edit to a translatable field, inside a row or not,
 * starts no shared draft, and an edit to a shared field or to a structure
 * starts no language's.
 */
export async function storePartDrafts(
  repo: VersionsRepository,
  input: {
    ref: VersionRef;
    locale: string;
    document: Record<string, unknown>;
    before: Record<string, unknown>;
    touched: ReadonlySet<string>;
    keys: PartKeys;
    existing: PartDrafts;
    createdBy?: string | null;
  }
): Promise<void> {
  const touches = (part: ReadonlySet<string>) =>
    touchesPart(input.touched, part);
  const { document } = input;
  const structured = structuredSharesChanged(input.touched, input.keys, {
    before: input.before,
    after: document,
  });
  // Each row records the part it holds (`draftSlotParts`).
  if (
    input.existing.shared ||
    structured.shared ||
    touches(input.keys.shared)
  ) {
    const next = {
      ...pick(document, input.keys.shared),
      ...structureShares(document, input.keys),
    };
    const { structured: shapes } = input.keys;
    // Every language's part is read only where the stored shared one still holds text.
    const leftOver =
      leftOverFields(valuesOf(input.existing.shared), shapes).length > 0;
    await repo.upsertWorkingDraft({
      ref: input.ref,
      locale: SHARED_DRAFT_SLOT,
      snapshot: leftOver
        ? keepingLeftOver(
            next,
            {
              locale: input.locale,
              parts: await repo.findAllWorkingDrafts(input.ref),
            },
            shapes
          )
        : next,
      createdBy: input.createdBy,
      parts: draftSlotParts(SHARED_DRAFT_SLOT),
    });
  }
  if (
    input.existing.language ||
    structured.language ||
    touches(input.keys.language)
  ) {
    await repo.upsertWorkingDraft({
      ref: input.ref,
      locale: input.locale,
      snapshot: {
        ...pick(document, input.keys.language),
        ...heldTextShares(
          document,
          input.keys,
          valuesOf(input.existing.language),
          input.before
        ),
      },
      createdBy: input.createdBy,
      parts: draftSlotParts(input.locale),
    });
  }
}

/**
 * What a write publishing a held change in one language hands its field-group save: kept by
 * part, a record of the ids the change gave new instances (`givenIds`), so each keeps the id the
 * change gave it where it is free, and a language published later finds its held text, kept by
 * that id, under it. Nothing for any other write.
 */
export function publishedChangeIds(promotesHeldChange: boolean): {
  givenIds?: Map<string, string>;
} {
  return promotesHeldChange && draftsKeptByPart()
    ? { givenIds: new Map<string, string>() }
    : {};
}

/**
 * A language's held draft `snapshot` as text keyed the way a stored version keeps it: each field
 * group instance's text by field name, not by the id of the instance it was written for
 * (`heldOverlayOf`), so a version made of the draft holds no key only a held draft reads. Laid on
 * the structure the draft's text goes on: `structures`, the shared draft's values, where it holds
 * the field, else `live`, the document as it stands. Text held for an instance that structure does
 * not hold is left out, as a publish leaves it: which instance it was is never guessed. Text a
 * publish lays on nothing in the instance there is kept, told apart (`heldOverlayWhole`).
 */
export function heldDraftAsText(
  snapshot: Record<string, unknown>,
  keys: PartKeys,
  structures: Record<string, unknown>,
  live: Record<string, unknown>
): Record<string, unknown> {
  let out = snapshot;
  for (const [name, shape] of keys.structured) {
    if (!Object.hasOwn(snapshot, name)) continue;
    const held = snapshot[name];
    const from = Object.hasOwn(structures, name) ? structures : live;
    const { structure } = splitSharedStructure(from[name], shape);
    const text = heldOverlayWhole(held, structure, shape);
    if (text === held) continue;
    if (out === snapshot) out = { ...snapshot };
    out[name] = text;
  }
  return out;
}

/**
 * A field holding one field group instance, as held, with the instance named by an id where it has
 * none: the one `before` holds where it is that instance, else the live one where it is that one
 * (a kind swapped back to the live one's within a held change, which its publish pairs with the
 * live instance and updates), a new one otherwise (see `withRowIds`). Kept in the shape it came
 * in, by itself or as a list of one.
 */
function withInstanceId(
  value: unknown,
  { before, live }: { before: unknown; live: unknown },
  newId: () => string,
  /** A field offering several field groups: an instance of another is put in the stored one's place. */
  offersSeveral: boolean,
  /** The document and field an id derived here is of (`idForKind`). */
  scope: string
): unknown {
  const instance = instanceHeld(value);
  if (!isPlainObject(instance)) return value;
  const stored = instanceHeld(before);
  // The instance as the held document holds it, else as live: an instance this one is.
  const storedOne = (several: boolean) =>
    storedIdFor(instance, stored, several) ??
    storedIdFor(instance, instanceHeld(live), several);
  // A field offering one field group writes its one stored instance in place, whatever id it is
  // sent under (`saveSingleComponentInTx`): held, it is that instance, under that instance's id.
  // One offering several puts an instance it is sent in the stored one's place as a new one.
  const inPlace = offersSeveral ? undefined : storedOne(false);
  const id =
    inPlace ??
    (namesNoInstance(instance)
      ? (storedOne(offersSeveral) ?? newId())
      : !isUuid(instance.id)
        ? idOfClientNamed(instance, scope)
        : offersSeveral
          ? idOfItsOwnKind(instance, stored, scope)
          : instance.id);
  if (id === instance.id) return value;
  const named = { ...instance, id };
  return Array.isArray(value) ? [named] : named;
}

/**
 * The id an instance sent under a name of a client's own (an id that is no UUID) is held under.
 * Every instance the system stores has a UUID, so it is a new one; a language's held text is kept
 * by a UUID (`heldOverlayOf`), and the publish would store it under a fresh one besides. It takes
 * a UUID derived from that name and its field group, so every language that sends it so names the
 * one instance, its held text is kept by that id, and the publish keeps it.
 */
function idOfClientNamed(
  instance: Record<string, unknown>,
  scope: string
): string {
  return idForKind(
    `${scope}\u0000${String(instance.id)}`,
    readFieldGroupType(instance) ?? ""
  );
}

/**
 * The id an instance of a field offering several field groups is held under, where it is sent
 * under the id of the instance `stored` holds of another field group: it is put in that one's
 * place, a new instance, and under the replaced one's id each language's text held for that one
 * would be laid on it. It takes an id of its own, derived from the id and its field group, so
 * every language that sends it so names the one instance (`stored` holds it under that id once a
 * save has). Any other instance keeps the id it is sent under.
 */
function idOfItsOwnKind(
  instance: Record<string, unknown>,
  stored: unknown,
  scope: string
): unknown {
  const { id } = instance;
  const kind = readFieldGroupType(instance);
  if (typeof id !== "string" || id === "" || kind === undefined) return id;
  if (!isPlainObject(stored) || stored.id === undefined) return id;
  const own = idForKind(`${scope}\u0000${id}`, kind);
  const replaced = stored.id === id && readFieldGroupType(stored) !== kind;
  return replaced || stored.id === own ? own : id;
}

/**
 * The id of `stored`, the instance the held document held, where `instance`, held with no id, is
 * that instance: always for a field offering one field group, which writes its one instance in
 * place whatever it is sent under; of its field group for one offering several (`isStoredOne`).
 */
function storedIdFor(
  instance: Record<string, unknown>,
  stored: unknown,
  offersSeveral: boolean
): string | undefined {
  if (!isPlainObject(stored)) return undefined;
  const { id } = stored;
  if (typeof id !== "string" || id === "") return undefined;
  const same =
    !offersSeveral ||
    isStoredOne(
      instance,
      readFieldGroupType(instance),
      stored,
      readFieldGroupType(stored)
    );
  return same ? id : undefined;
}

/**
 * The shared fields a pending change is judged on for being out of date, out
 * of the document's `shared` ones. Kept by part, a language's draft holds no
 * shared value but its copy of a translated component's shared parts
 * (`byHand`), so those alone are judged, against the base the draft began
 * from; otherwise the change carries every shared value, and every one is.
 * The one answer every path that publishes a pending change judges with.
 */
export function sharedFieldsJudged(
  shared: readonly string[],
  byHand: ReadonlySet<string>
): string[] {
  return draftsKeptByPart()
    ? shared.filter(name => byHand.has(name))
    : [...shared];
}
