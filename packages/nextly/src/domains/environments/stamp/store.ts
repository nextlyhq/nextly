/**
 * The one place the site's record (`shape`) is read and written.
 *
 * Its key is this module's own and is not exported, so nothing else can
 * address the row: an import, a copy, a restore of content or a setting has
 * no way to write it. Three writes exist, and each says what it may do:
 *
 * - `writeFirstStamp` makes the stamp where the database has none, and never
 *   changes one that is there: two first starts together leave the first
 *   one's stamp, which both then read.
 * - `adoptStamp` replaces a stamp, keeping the one it replaced as
 *   `adoptedFrom`: the one way a stamp's environment changes. It refuses the
 *   database the stamp was written in under another environment: only a
 *   copy of it can be adopted as something else.
 * - `setDevelopmentMark` sets or removes the development mark beside the
 *   stamp, and refuses to set it on a `staging` or `production` stamp,
 *   changing nothing.
 *
 * A row this release cannot read is reported as such and written by none of
 * them.
 *
 * @module domains/environments/stamp/store
 * @experimental
 */

import { isDeepStrictEqual } from "node:util";

import type { MetaService } from "../../meta/services/meta-service";

import {
  siteRecordSchema,
  stampFields,
  type DevelopmentMark,
  type SiteRecord,
  type SiteStamp,
  type SiteStampFields,
} from "./shape";

/** The row's key in `nextly_meta`. */
const SITE_RECORD_KEY = "site.stamp";

/** How often a write that lost a race to another writer reads again and retries. */
const ATTEMPTS = 5;

/** The meta calls the store uses. */
export type StampMeta = Pick<
  MetaService,
  "getEntry" | "insertIfAbsent" | "compareAndSet"
>;

/** What the database holds for the site's record. */
export type StoredSiteRecord =
  | { kind: "absent" }
  | {
      kind: "present";
      record: SiteRecord;
      /** The value as stored, which a conditional write compares against. */
      stored: unknown;
    }
  | { kind: "unreadable" };

/**
 * The site's record as the database holds it: absent, read, or present in a
 * form this release cannot read.
 *
 * @experimental
 */
export async function readSiteRecord(
  meta: Pick<MetaService, "getEntry">
): Promise<StoredSiteRecord> {
  const entry = await meta.getEntry<unknown>(SITE_RECORD_KEY);
  if (!entry.present) return { kind: "absent" };
  const parsed = siteRecordSchema.safeParse(entry.value);
  return parsed.success
    ? { kind: "present", record: parsed.data, stored: entry.value }
    : { kind: "unreadable" };
}

/**
 * Move the row from `stored` to `next` where it still holds `stored`, or
 * create it with `next` where it is absent. Whether it landed is read back by
 * the caller, which decides again from what it finds.
 */
async function writeFrom(
  meta: StampMeta,
  found: StoredSiteRecord,
  next: SiteRecord
): Promise<void> {
  if (found.kind === "absent") {
    await meta.insertIfAbsent(SITE_RECORD_KEY, next);
  } else if (found.kind === "present") {
    await meta.compareAndSet(SITE_RECORD_KEY, found.stored, next);
  }
}

/**
 * Make `stamp` the database's stamp where it has none, keeping any
 * development mark already there; a stamp already there is left as it is.
 * Answers the record as it stands afterwards, whoever wrote it.
 *
 * @experimental
 */
export async function writeFirstStamp(
  meta: StampMeta,
  stamp: SiteStamp
): Promise<StoredSiteRecord> {
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    const found = await readSiteRecord(meta);
    if (found.kind === "unreadable") return found;
    if (found.kind === "present" && found.record.stamp !== null) return found;
    await writeFrom(meta, found, {
      v: 1,
      stamp,
      developmentMark:
        found.kind === "present" ? found.record.developmentMark : null,
    });
  }
  return readSiteRecord(meta);
}

/** What `adoptStamp` did. */
export type AdoptResult =
  | { kind: "adopted"; stamp: SiteStamp }
  | {
      /** The stamp is not the one the caller expected: someone changed it first. */
      kind: "stamp-moved";
      found: StoredSiteRecord;
    }
  | {
      /**
       * Refused: this is the very database the stamp was written in, not a
       * copy of it, and the deploy says another environment (a preview, which
       * is staging, pointed at production's database). Such a site needs a
       * database of its own, which can then be adopted. Nothing changed.
       */
      kind: "same-database";
      stamp: SiteStamp;
    };

/**
 * Replace the stamp `expected` with one made of `next`, keeping `expected`'s
 * own fields as `adoptedFrom`. Only where the database still holds
 * `expected`, so a person adopting from a page that has since gone stale
 * changes nothing. Refused where `next`, the stamp of the database being
 * adopted, has the database fingerprint `expected` recorded and another
 * environment: that database is the one the stamp belongs to, still in use
 * under it, not a copy. The same database under the same environment adopts
 * (production moved to a new host project, keeping its database), keeping the
 * old project identity in `adoptedFrom`.
 *
 * @experimental
 */
export async function adoptStamp(
  meta: StampMeta,
  expected: SiteStamp,
  next: SiteStampFields,
  adoptedAt: Date
): Promise<AdoptResult> {
  // Refused before anything is read or written: no state of the row can make
  // relabeling the stamped database itself as another environment right.
  if (
    next.databaseFingerprint !== null &&
    next.databaseFingerprint === expected.databaseFingerprint &&
    next.environment !== expected.environment
  ) {
    return { kind: "same-database", stamp: expected };
  }
  // Only the replaced stamp's own fields: an adoption keeps the stamp it
  // replaced, not that stamp's own history.
  const stamp: SiteStamp = {
    ...stampFields(next),
    adoptedFrom: {
      stamp: stampFields(expected),
      adoptedAt: adoptedAt.toISOString(),
    },
  };
  const found = await readSiteRecord(meta);
  if (
    found.kind !== "present" ||
    !isDeepStrictEqual(found.record.stamp, expected)
  ) {
    return { kind: "stamp-moved", found };
  }
  const moved = await meta.compareAndSet(SITE_RECORD_KEY, found.stored, {
    ...found.record,
    stamp,
  } satisfies SiteRecord);
  return moved
    ? { kind: "adopted", stamp }
    : { kind: "stamp-moved", found: await readSiteRecord(meta) };
}

/** What `setDevelopmentMark` did. */
export type DevelopmentMarkResult =
  | { kind: "set" }
  | {
      /** Refused: the database is stamped as a live site. Nothing changed. */
      kind: "refused";
      stamp: SiteStamp;
    }
  | { kind: "unreadable" }
  | {
      /** Another writer changed the row each time this one tried. Nothing changed. */
      kind: "contended";
    };

/** Whether a stamp's environment refuses the development mark. */
export function refusesDevelopmentMark(stamp: SiteStamp | null): boolean {
  return (
    stamp?.environment === "staging" || stamp?.environment === "production"
  );
}

/**
 * Set the development mark (`mark`), or remove it (`null`), beside the
 * stamp. Setting it is refused on a database stamped `staging` or
 * `production`, naming the stamp and changing nothing, so a database address
 * can never make a live site's database count as a development copy.
 * Removing it is never refused: it only takes a mark away.
 *
 * @experimental
 */
export async function setDevelopmentMark(
  meta: StampMeta,
  mark: DevelopmentMark | null
): Promise<DevelopmentMarkResult> {
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    const found = await readSiteRecord(meta);
    if (found.kind === "unreadable") return found;
    const stamp = found.kind === "present" ? found.record.stamp : null;
    if (mark !== null && stamp !== null && refusesDevelopmentMark(stamp)) {
      return { kind: "refused", stamp };
    }
    if (found.kind === "absent" && mark === null) return { kind: "set" };
    await writeFrom(meta, found, { v: 1, stamp, developmentMark: mark });
    const after = await readSiteRecord(meta);
    if (
      after.kind === "present" &&
      isDeepStrictEqual(after.record.developmentMark, mark) &&
      isDeepStrictEqual(after.record.stamp, stamp)
    ) {
      return { kind: "set" };
    }
  }
  return { kind: "contended" };
}
