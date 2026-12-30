/**
 * Whether what a part holds now is the content its approval approved, told by the part's fields
 * where the two are not written alike.
 *
 * An approval keeps a digest of the version a reviewer was shown (`approval-digest`). A version
 * recorded while a change waits holds each value as it was sent, and the one its publish records
 * holds each as the database keeps it: a row of a field group carries its table's timestamps and
 * an id, a decimal is the text of its column, a date is its instant, and a link is the id of the
 * entry it was sent with. Nobody changed any of these, so where the digest differs, both sides are
 * read as the write stores them, by the definitions, and compared.
 *
 * Two values written differently are the same here only where a write or a read makes them one, and
 * only where the definitions say the value is one it does that to. These are all of them:
 * - Null and a key left out, on a row: a version holds a field never set either way, and a field
 *   group's row is written whole.
 * - Null, a key left out and `""`, for a text its table keeps per language, by itself or inside a
 *   group or a repeater: a read gives a blank one as none. On every site, since every installation
 *   keeps such texts so, one with a single language among them. Which texts those are, and what is
 *   read of them, is asked of what the read itself asks (`textsKept`, `withTextsAsRead`): a text
 *   every language shares isn't one, nor is one laid out by a group with no name.
 * - Null and `[]`, for the rows of a repeatable field group and an entry's many-to-many links: they
 *   are rows of another table, of which none is read as an empty list.
 * - Null and `""`, for a date's column, which has no empty text. On a field group's row only SQLite
 *   takes `""` for one at all: elsewhere its write fails.
 * - A date's spellings, by its instant, and its fraction as the database in use keeps it
 *   (`INSTANT_KEPT`).
 * - A decimal's spellings, by its number: its column keeps the number, and so does JSON. SQLite's
 *   column keeps a double, so two decimals of one double are one there (`decimalAsStored`).
 * - A link by its id or by its entry, with its collection where it may name several, and a single
 *   link's list by its first: the write keeps the reference (`normalizeRelationshipFields`).
 * - A field group's one instance of several kinds, by itself or in a list, everywhere: it is read
 *   alike; and null and `[]` for it on a row, where none is read as an empty list.
 * - A row's id, where the approved row had none: its write gives it one.
 * - What the definitions don't name on a field group's row: its write drops it, and its table adds
 *   the timestamps.
 * - The order of an object's keys, which JSON doesn't keep.
 *
 * Whatever has no such reason is a change: null and `[]` for a list kept in a column, null and a key
 * left out in JSON, null and 0 or false. A field group held inside a group or a repeater is stored
 * as it was sent, the words of an entry linked in it among them, so of all these only the blank
 * text, the instance's list and the row's id hold there; and a JSON value is compared as it is.
 *
 * @module domains/workflows/approved-content
 */
import { declaresOwnId } from "../../collections/fields/repeater-row-identity";
import type { FieldConfig } from "../../collections/fields/types";
import { canonicalJson } from "../../shared/lib/canonical-json";
import { decimalByValue, isDecimalField } from "../../shared/lib/decimal-text";
import { normalizeRelationshipFields } from "../../shared/lib/field-transform";
import { storageTypeToken } from "../../shared/lib/plugin-storage";
import type { SupportedDialect } from "../../types/database";
import { fieldsOfRow } from "../field-groups/decimals-by-value";
import { fieldGroupOfInstance } from "../field-groups/field-group-instances";
import { holdsOneOfSeveral, instanceHeld } from "../field-groups/one-instance";
import { isFieldGroupFieldType } from "../field-groups/storage/field-group-field-type";
import { currentFieldGroupTypeKey } from "../field-groups/storage/field-group-type-key";
import { isBlank } from "../i18n/blank-value";
import type { LocalizedFieldRef } from "../i18n/companion-join";
import { storesPerLanguage } from "../i18n/per-language-storage";
import {
  localizedFieldRefs,
  type CompanionFieldLike,
} from "../i18n/runtime/companion-schema-build";
import { withShapesFrom } from "../i18n/runtime/component-shapes";
import { assembleSharedStructure } from "../i18n/shared-structure";
import { usesJunctionTable } from "../schema/field-rules";
import type { VersionsDbApi } from "../versions/db-api";
import type { ComponentSchemas } from "../versions/restore-snapshot";
import { resolveComponentSchemas } from "../versions/restore-version";
import { snapshotRecord } from "../versions/shared-publish-base";
import { VersionsRepository } from "../versions/versions-repository";

import {
  keysLeftOut,
  partExemptFields,
  stillApproved,
} from "./approval-digest";
import type { DocumentTable } from "./part-versions";
import type { ReviewApproval, ReviewDocument } from "./review-state-repository";
import { withSharedValuesOf } from "./shared-values";

type Values = Record<string, unknown>;

/**
 * Where a value is kept, which decides what its write does to it. In a column of a table's row, a
 * collection entry's (`entry`), whose many-to-many links are rows of a table of their own, or
 * another's (`column`), a Single's or a field group's. As `json`, in a group or a repeater such a
 * row holds. Or `inline`, in a field group held in one of those, which is stored as it was sent.
 */
type Place = "entry" | "column" | "json" | "inline";

/** Whether a value is kept in a column of its own. */
function inColumn(place: Place): boolean {
  return place === "entry" || place === "column";
}

/** One reading of a document: the field groups its fields reach, and each row found on the way. */
interface Reading {
  dialect: SupportedDialect;
  groups: ComponentSchemas;
  /** What each field group's table keeps per language, by its slug. */
  texts: ReadonlyMap<string, readonly LocalizedFieldRef[]>;
  /**
   * The objects the definitions say are rows the system gives an id: a field group's instance, and
   * a repeater's row that declares no `id` of its own.
   */
  rows: WeakSet<object>;
}

/** A plain object, and not a date, which is compared as the text it is stored as. */
function isValues(value: unknown): value is Values {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    !(value instanceof Date)
  );
}

const isEmptyList = (value: unknown) =>
  Array.isArray(value) && value.length === 0;

/** `value`, or each item of a list, through `read`. */
function eachOf(value: unknown, read: (item: unknown) => unknown): unknown {
  return Array.isArray(value) ? value.map(read) : read(value);
}

/** The fields a group or a repeater holds, or none for any other field. */
function innerFieldsOf(field: FieldConfig): readonly FieldConfig[] | undefined {
  if (field.type !== "group" && field.type !== "repeater") return undefined;
  const { fields } = field as { fields?: unknown };
  return Array.isArray(fields) ? (fields as FieldConfig[]) : undefined;
}

/**
 * Whether what a field holds is kept as rows of another table, of which none is read as an empty
 * list: a repeatable field group's, and an entry's many-to-many links.
 */
function holdsRows(field: FieldConfig, place: Place): boolean {
  if (isFieldGroupFieldType(field.type)) {
    return (
      inColumn(place) && (field as { repeatable?: unknown }).repeatable === true
    );
  }
  return place === "entry" && usesJunctionTable(field);
}

/**
 * What the table of `entity`, a document's or a field group's, keeps per language: what its
 * translations table is built from and its reads put together (`localizedFieldRefs`), each
 * container with what it holds of a text inside.
 */
function textsKept(
  entity: { localized: boolean; fields: readonly FieldConfig[] },
  groups: ComponentSchemas
): LocalizedFieldRef[] {
  if (!storesPerLanguage(entity)) return [];
  const named = entity.fields as readonly CompanionFieldLike[];
  return withShapesFrom(localizedFieldRefs(named), groups);
}

/**
 * `row`, a table's own, with its texts as a read gives them where no other language is asked: one
 * that is blank or left out as none, inside a container too (`assembleSharedStructure`).
 */
function withTextsAsRead(
  row: Values,
  texts: readonly LocalizedFieldRef[]
): Values {
  const read = { ...row };
  for (const { name, sharedStructure } of texts) {
    if (sharedStructure === undefined) {
      if (isBlank(read[name])) read[name] = null;
    } else if (Object.hasOwn(read, name)) {
      read[name] = assembleSharedStructure(read[name], [], sharedStructure);
    }
  }
  return read;
}

/** Whether a field's own column holds an instant, which has no form for an empty text. */
function holdsDate(field: FieldConfig, place: Place): boolean {
  return inColumn(place) && storageTypeToken(field) === "date";
}

/** A link by the reference its write keeps of it (`normalizeRelationshipFields`). */
function linkAsStored(field: FieldConfig & { name: string }, value: unknown) {
  const holder: Values = { [field.name]: value };
  normalizeRelationshipFields(holder, [field]);
  return holder[field.name];
}

/**
 * What each database keeps of an instant in milliseconds: PostgreSQL all of it, SQLite the second
 * it stands in, and MySQL the nearest second, since its column rounds. No field's date column is
 * made with a precision of its own. A MySQL server set to cut the fraction instead
 * (`TIME_TRUNCATE_FRACTIONAL`) keeps the second before the one named here from half a second on, so
 * a date sent with such a fraction reads as changed there, and its publish is refused.
 */
const INSTANT_KEPT: Record<SupportedDialect, (at: number) => number> = {
  postgresql: at => at,
  sqlite: at => Math.floor(at / 1000),
  mysql: at => Math.round(at / 1000),
};

/** A date by its instant, as far as the database in use keeps one. */
function dateAsStored(value: unknown, dialect: SupportedDialect): unknown {
  if (typeof value !== "string" && !(value instanceof Date)) return value;
  const at = new Date(value).getTime();
  return Number.isNaN(at) ? value : INSTANT_KEPT[dialect](at);
}

/** Whether a whole number fits the 64 bits SQLite keeps one in, digit by digit. */
const fitsInteger = (whole: bigint) => BigInt.asIntN(64, whole) === whole;

/**
 * A decimal by its number, as the database in use keeps it. PostgreSQL and MySQL keep its digits, and
 * so does JSON. SQLite's column keeps a whole number written as text digit by digit, and any other
 * decimal as a double, which it writes out with digits of its own (`"0.0009859999999999999"`): two
 * that are one double are one value there, and two whole numbers are told apart to the last digit.
 */
function decimalAsStored(
  value: unknown,
  place: Place,
  dialect: SupportedDialect
): unknown {
  const exact = decimalByValue(value);
  if (dialect !== "sqlite" || !inColumn(place) || exact === value) {
    // Given back as it is, it is no decimal; a number is given its spelling.
    return exact;
  }
  const whole =
    typeof value === "string" && /^-?\d+$/.test(value) ? BigInt(value) : null;
  if (whole !== null && fitsInteger(whole)) return exact;
  const kept = Number(value);
  return decimalByValue(
    Number.isInteger(kept) && fitsInteger(BigInt(kept))
      ? String(BigInt(kept))
      : kept
  );
}

/** One value that holds no fields of its own, as a column or a container's JSON keeps it. */
function plainAsStored(
  field: FieldConfig,
  value: unknown,
  place: Place,
  { dialect }: Reading
): unknown {
  if (place === "inline") return value;
  if (field.type === "relationship" || field.type === "upload") {
    return linkAsStored(field, value);
  }
  if (isDecimalField(field)) return decimalAsStored(value, place, dialect);
  return holdsDate(field, place) ? dateAsStored(value, dialect) : value;
}

/** One instance of a field group, as its own row or its container keeps it. */
function instanceAsStored(
  field: FieldConfig,
  value: unknown,
  place: Place,
  reading: Reading
): unknown {
  const slug = fieldGroupOfInstance(field, value);
  const group = slug === undefined ? undefined : reading.groups.get(slug);
  if (!isValues(value) || slug === undefined || group === undefined) {
    return value;
  }
  if (group.resolved === false) return value;
  const own = fieldsOfRow(group.fields);
  const read = inColumn(place)
    ? withTextsAsRead(value, reading.texts.get(slug) ?? [])
    : value;
  // A row of the field group's table keeps its declared fields, one left out as none, beside its
  // id and its kind: what else a read gives of it, its timestamps among them, is the table's.
  const row = inColumn(place)
    ? {
        ...Object.fromEntries(
          own.map(each => [each.name, read[String(each.name)] ?? null])
        ),
        id: value.id,
        [currentFieldGroupTypeKey]: slug,
      }
    : value;
  const stored = rowAsStored(
    row,
    own,
    inColumn(place) ? "column" : "inline",
    reading
  );
  reading.rows.add(stored);
  return stored;
}

/** A group's value or a repeater's rows. */
function containerAsStored(
  field: FieldConfig,
  inner: readonly FieldConfig[],
  value: unknown,
  place: Place,
  reading: Reading
): unknown {
  const within = place === "inline" ? "inline" : "json";
  return eachOf(value, item => {
    if (!isValues(item)) return item;
    const row = rowAsStored(item, fieldsOfRow(inner), within, reading);
    if (field.type === "repeater" && !declaresOwnId(inner)) {
      reading.rows.add(row);
    }
    return row;
  });
}

/** One field's value as its write stores it. */
function valueAsStored(
  field: FieldConfig,
  value: unknown,
  place: Place,
  reading: Reading
): unknown {
  if (value === "" && holdsDate(field, place)) return null;
  if (value === null || value === undefined) {
    return holdsRows(field, place) ? [] : value;
  }
  if (isFieldGroupFieldType(field.type)) {
    // In JSON a list with none stays one, and is read as one.
    const itself =
      holdsOneOfSeveral(field) && (inColumn(place) || !isEmptyList(value));
    return eachOf(itself ? instanceHeld(value) : value, each =>
      instanceAsStored(field, each, place, reading)
    );
  }
  const inner = innerFieldsOf(field);
  return inner === undefined
    ? plainAsStored(field, value, place, reading)
    : containerAsStored(field, inner, value, place, reading);
}

/** A copy of `row` with each value of `fields` it names as its write stores it. */
function rowAsStored(
  row: Values,
  fields: readonly FieldConfig[],
  place: Place,
  reading: Reading
): Values {
  const stored = { ...row };
  for (const field of fields) {
    const name = String(field.name);
    if (!Object.hasOwn(stored, name)) continue;
    stored[name] = valueAsStored(field, stored[name], place, reading);
  }
  return stored;
}

/**
 * Whether `now` holds what `approved` does. A row approved before it had an id may have one now:
 * its write gives it that.
 */
function holdsApproved(
  approved: unknown,
  now: unknown,
  rows: WeakSet<object>
): boolean {
  if (Array.isArray(approved) && Array.isArray(now)) {
    return (
      approved.length === now.length &&
      approved.every((item, index) => holdsApproved(item, now[index], rows))
    );
  }
  if (!isValues(approved) || !isValues(now)) {
    return canonicalJson(approved) === canonicalJson(now);
  }
  const given =
    approved.id === undefined && rows.has(approved) && rows.has(now);
  // By their own keys alone: a value inherited is none the author wrote.
  const own = (held: Values, key: string) =>
    Object.hasOwn(held, key) ? held[key] : undefined;
  return [...new Set([...Object.keys(approved), ...Object.keys(now)])].every(
    key =>
      (given && key === "id") ||
      holdsApproved(own(approved, key), own(now, key), rows)
  );
}

/** What a comparison with an approval reads. */
export interface ApprovedQuestion {
  document: ReviewDocument;
  /** The part approved: a language, or null for the shared part. */
  part: string | null;
  approval: Pick<ReviewApproval, "digest" | "versionNo">;
  /** What the part shows now, as a version holds it. */
  snapshot: unknown;
  /** The document's fields, the translated ones among them, and the database they are kept in. */
  table: Pick<DocumentTable, "fields" | "translated" | "dialect" | "localized">;
  /** The fields the workflow lets an edit change while an approval stands. */
  exemptFields: readonly string[];
}

/** How many versions recorded after the approved one are read at once for its shared values. */
const LATER_VERSIONS = 50;

/**
 * The content the approval's digest was made of, or undefined where the history no longer holds it.
 *
 * The version the approval names, told by the digest. A language is approved as it is shown: its
 * own version with the shared values of the document's newest one, which another language's later
 * save may have recorded, so those are laid over it from each of the versions that follow, up to
 * the newest, until one makes that content.
 */
async function approvedContent(
  db: VersionsDbApi,
  question: ApprovedQuestion,
  exempt: readonly string[]
): Promise<unknown> {
  const { approval, document, part, table } = question;
  const isIt = (content: unknown) =>
    stillApproved(approval.digest, content, document.scopeKind, exempt);
  const versions = new VersionsRepository(db);
  const named = await versions.findByVersionNo(document, approval.versionNo);
  if (named === undefined) return undefined;
  if (isIt(named.snapshot)) return named.snapshot;
  const { translated } = table;
  if (part === null || translated === null) return undefined;
  const newest = await versions.getMaxVersionNo(document);
  for (let no = approval.versionNo + 1; no <= newest; no += LATER_VERSIONS) {
    const later = await versions.snapshotsByVersionNo(
      document,
      Array.from({ length: LATER_VERSIONS }, (_, i) => no + i)
    );
    for (const shared of later.values()) {
      const content = withSharedValuesOf(
        document,
        named.snapshot,
        shared,
        translated
      );
      if (isIt(content)) return content;
    }
  }
  return undefined;
}

/**
 * Whether a part still holds what its approval approved: by the approval's digest, and where that
 * differs, by the approved version itself, both read as a write stores them.
 */
export async function holdsApprovedContent(
  db: VersionsDbApi,
  question: ApprovedQuestion
): Promise<boolean> {
  const { approval, document, part, snapshot, table } = question;
  const exempt = partExemptFields(
    question.exemptFields,
    part,
    table.translated
  );
  const entity = document.scopeKind;
  if (stillApproved(approval.digest, snapshot, entity, exempt)) return true;
  const approved = await approvedContent(db, question, exempt);
  if (approved === undefined) return false;
  const groups = await resolveComponentSchemas(
    [...table.fields],
    (db as { getDrizzle?: () => unknown }).getDrizzle?.()
  );
  const reading: Reading = {
    dialect: table.dialect,
    groups,
    texts: new Map(
      [...groups].map(([slug, group]) => [slug, textsKept(group, groups)])
    ),
    rows: new WeakSet(),
  };
  const fields = fieldsOfRow(table.fields);
  const own = document.scopeKind === "collection" ? "entry" : "column";
  const left = new Set([...keysLeftOut(entity), ...exempt]);
  // As the digest reads them: without the framework's keys and the exempt fields, and a top-level
  // field holding nothing like one that is absent.
  const texts = textsKept(table, groups);
  const contentOf = (held: unknown): Values =>
    Object.fromEntries(
      Object.entries(
        rowAsStored(
          withTextsAsRead(snapshotRecord(held), texts),
          fields,
          own,
          reading
        )
      ).filter(
        ([key, value]) =>
          !left.has(key) && value !== null && value !== undefined
      )
    );
  return holdsApproved(contentOf(approved), contentOf(snapshot), reading.rows);
}
