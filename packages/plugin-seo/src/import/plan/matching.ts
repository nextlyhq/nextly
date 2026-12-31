/**
 * Matching each imported record to the page it is about, by its served
 * address, and what a record that matches nothing becomes.
 */

import {
  originOfAddress,
  pathOfAddress,
  type ImportedRecord,
} from "../records";
import type { ReadVersion } from "../versions";

import type { Decision } from "./decisions";
import type { AskedRedirect, PlannedPage } from "./model";

/** What a record was matched to: a page's versions, more than one page, or none. */
type Found = ReadVersion[] | "ambiguous" | undefined;

/** A page in one language: every form of it there is one place for a record. */
const placeOf = (version: ReadVersion) =>
  `${version.type}|${version.id}|${version.locale ?? ""}`;

/**
 * The address a version is served at, as a file's address is read: decoded
 * and without a trailing slash, in its own language, with the origin it is
 * served on where its language has a domain of its own.
 */
function servedAddress(
  version: ReadVersion
): { origin?: string; path: string } | undefined {
  const served = version.served ?? version.path;
  if (served === undefined) return undefined;
  const path = pathOfAddress(served);
  if (path === undefined) return undefined;
  const origin = originOfAddress(served);
  return origin === undefined ? { path } : { origin, path };
}

/** Adds `place` to the places found at `at`. */
function add(map: Map<string, Set<string>>, at: string, place: string): void {
  map.set(at, new Set([...(map.get(at) ?? []), place]));
}

/** Where each version can be found: by key, place, address, path and slug. */
interface VersionIndex {
  byKey: Map<string, ReadVersion>;
  places: Map<string, ReadVersion[]>;
  byAddress: Map<string, Set<string>>;
  byPath: Map<string, Set<string>>;
  bySlug: Map<string, Set<string>>;
  /** The origins languages are served on, each a language's own domain. */
  origins: Set<string>;
  /** The paths of pages of a type that isn't translated, served on every origin. */
  byUnlocalizedPath: Map<string, Set<string>>;
}

/**
 * Each version indexed where a record can name it. An address on a
 * language's own domain is found by its origin and path. By its path alone,
 * as an address on another site (the old one) or with no origin is read,
 * only the default language is found where the languages have domains,
 * since every language serves the same path there; by slug, the default
 * language alone.
 */
function indexOf(
  versions: readonly ReadVersion[],
  defaultLocale: string | undefined
): VersionIndex {
  const index: VersionIndex = {
    byKey: new Map(),
    places: new Map(),
    byAddress: new Map(),
    byPath: new Map(),
    bySlug: new Map(),
    origins: new Set(),
    byUnlocalizedPath: new Map(),
  };
  for (const version of versions) {
    index.byKey.set(version.key, version);
    const place = placeOf(version);
    index.places.set(place, [...(index.places.get(place) ?? []), version]);
    const inDefault =
      version.locale === undefined || version.locale === defaultLocale;
    indexAddress(index, version, place, inDefault);
    if (version.slug !== undefined && inDefault) {
      add(index.bySlug, version.slug, place);
    }
  }
  return index;
}

/** Indexes the address `version` is served at, as `indexOf` says. */
function indexAddress(
  index: VersionIndex,
  version: ReadVersion,
  place: string,
  inDefault: boolean
): void {
  const served = servedAddress(version);
  if (served === undefined) return;
  if (version.locale === undefined) {
    add(index.byUnlocalizedPath, served.path, place);
  }
  if (served.origin !== undefined) {
    index.origins.add(served.origin);
    add(index.byAddress, `${served.origin}${served.path}`, place);
  }
  if (served.origin === undefined || inDefault) {
    add(index.byPath, served.path, place);
  }
}

/** The versions of the one place `found` names, or why there are none. */
function onePlace(index: VersionIndex, found: ReadonlySet<string>): Found {
  if (found.size === 0) return undefined;
  if (found.size > 1) return "ambiguous";
  const [only] = found;
  return only === undefined ? undefined : index.places.get(only);
}

/** The versions a record read from a page names: that version, or its default language. */
function pageVersions(
  index: VersionIndex,
  page: NonNullable<ImportedRecord["match"]["page"]>,
  defaultLocale: string | undefined
): Found {
  if (page.version !== undefined) {
    const found = index.byKey.get(page.version);
    return found === undefined ? undefined : [found];
  }
  const list = [...index.byKey.values()].filter(
    each =>
      each.type === page.type &&
      each.id === page.id &&
      (each.locale === undefined || each.locale === defaultLocale)
  );
  return list.length === 0 ? undefined : list;
}

/**
 * The versions each record could be: the one version a field group was read
 * from, or every form of the page in the language its address is served in,
 * or, by slug, in the default language.
 */
export function matcher(
  versions: readonly ReadVersion[],
  defaultLocale: string | undefined
): (record: ImportedRecord) => Found {
  const index = indexOf(versions, defaultLocale);
  return ({ match }) => {
    if (match.page !== undefined) {
      return pageVersions(index, match.page, defaultLocale);
    }
    const atAddress =
      match.path === undefined || match.origin === undefined
        ? undefined
        : index.byAddress.get(`${match.origin}${match.path}`);
    if (atAddress !== undefined) return onePlace(index, atAddress);
    // An address on a language's own domain names that language alone: one
    // no page holds there matches nothing, rather than another language.
    // A page of a type that isn't translated is the same on every one.
    if (match.origin !== undefined && index.origins.has(match.origin)) {
      const shared =
        match.path === undefined
          ? undefined
          : index.byUnlocalizedPath.get(match.path);
      return shared === undefined ? undefined : onePlace(index, shared);
    }
    const atPath =
      match.path === undefined ? undefined : index.byPath.get(match.path);
    if (atPath !== undefined) return onePlace(index, atPath);
    const atSlug =
      match.slug === undefined ? undefined : index.bySlug.get(match.slug);
    return atSlug === undefined ? undefined : onePlace(index, atSlug);
  };
}

/** The records an import passes over, by why. */
export interface Skipped {
  unmatched: string[];
  ambiguous: string[];
  repeated: string[];
  redirectsWithoutAddress: number;
}

/** Every record matched and decided: the pages' changes and the redirects. */
interface Matched {
  planned: PlannedPage[];
  redirects: AskedRedirect[];
  skipped: Skipped;
}

/**
 * A record's redirect, where it asks for one that can be added: from an
 * address no page here holds. Where it cannot, why is counted.
 */
function redirectOf(
  record: ImportedRecord,
  skipped: Skipped
): AskedRedirect | undefined {
  if (record.redirect === undefined) return undefined;
  const { source } = record.redirect;
  if (source === undefined) {
    skipped.redirectsWithoutAddress++;
    return undefined;
  }
  const { address } = record.redirect;
  return {
    source,
    ...(address === undefined ? {} : { address }),
    target: record.redirect.target,
    permanent: record.redirect.permanent,
  };
}

/** A version and what was decided for it, as the plan keeps it. */
function plannedOf(version: ReadVersion, decision: Decision): PlannedPage {
  return {
    type: version.type,
    id: version.id,
    label: version.label,
    ...(version.rev === undefined ? {} : { rev: version.rev }),
    key: version.key,
    ...(version.locale === undefined ? {} : { locale: version.locale }),
    ...(version.language === undefined ? {} : { language: version.language }),
    form: version.form,
    write: version.write,
    inTransaction: version.inTransaction,
    ...(version.leftOut === undefined ? {} : { leftOut: version.leftOut }),
    writes: decision.writes,
    seo: version.stored,
    places: decision.places,
    same: decision.same,
    kept: decision.kept,
    neverServed: decision.neverServed,
    values: decision.values,
  };
}

/** Match each record to its versions and decide each one's changes. */
export function matchRecords(
  records: readonly ImportedRecord[],
  find: (record: ImportedRecord) => Found,
  decideFor: (record: ImportedRecord, version: ReadVersion) => Decision
): Matched {
  const skipped: Skipped = {
    unmatched: [],
    ambiguous: [],
    repeated: [],
    redirectsWithoutAddress: 0,
  };
  const planned = new Map<string, PlannedPage>();
  const redirects: AskedRedirect[] = [];
  for (const record of records) {
    const found = find(record);
    // A redirect from the record's own address is tried by the redirect
    // rules, which refuse one from an address a published page holds; the
    // record's values still go to the page it matched, wherever that is now.
    const redirect = redirectOf(record, skipped);
    if (redirect !== undefined) redirects.push(redirect);
    if (found === undefined) {
      if (record.match.page === undefined && redirect === undefined) {
        skipped.unmatched.push(record.label);
      }
    } else if (found === "ambiguous") skipped.ambiguous.push(record.label);
    else if (found.some(version => planned.has(version.key))) {
      skipped.repeated.push(record.label);
    } else {
      // Each version keeps values of its own, so each is decided on its own.
      for (const version of found) {
        planned.set(
          version.key,
          plannedOf(version, decideFor(record, version))
        );
      }
    }
  }
  return { planned: [...planned.values()], redirects, skipped };
}
