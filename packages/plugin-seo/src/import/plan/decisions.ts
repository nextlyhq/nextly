/**
 * Deciding, for each place on a matched page, whether the import changes it:
 * text, the canonical address, the image and whether the page is hidden.
 */

import type { ReadPage } from "../../bulk/pages";
import { typedCanonical } from "../../canonical";
import { isRecord } from "../../plain-values";
import { resolveOrder } from "../../resolver/order";
import { typedPageLevel } from "../../tab/typed";
import type { ImportTarget } from "../contract";
import {
  fillTemplate,
  idText,
  textValue,
  type ImportedRecord,
  type TemplateValues,
} from "../records";

import { CANONICAL_ELSEWHERE, STORED, TEXT_PLACES } from "./model";
import type { ReportedValues } from "./model";
import { same } from "./wording";

/**
 * A canonical that names the page's own address, which it has anyway: its
 * path, alone or on one of the site's own origins, with no query or
 * fragment. Anything else names another address, and is kept.
 */
function ownAddress(
  canonical: string,
  page: Decided,
  origins: readonly string[]
): boolean {
  // Where the page is served in its language: its prefix, or its domain.
  const served = page.served ?? page.path;
  if (served === undefined) return false;
  let url: URL;
  let home: URL;
  try {
    url = new URL(canonical, RELATIVE);
    home = new URL(served, RELATIVE);
  } catch {
    return false;
  }
  if (url.search !== "" || url.hash !== "") return false;
  const onSite =
    url.origin === RELATIVE ||
    (home.origin === RELATIVE
      ? origins.includes(url.origin)
      : url.origin === home.origin);
  const trim = (path: string) => path.replace(/\/+$/, "") || "/";
  return onSite && trim(url.pathname) === trim(home.pathname);
}

/** The origin a relative address is read on, and known by. */
const RELATIVE = "https://relative.invalid";

/** A page a record's values are decided for: one version, served where it is. */
type Decided = ReadPage & { served?: string };

/** What the decisions over every page counted, for the dry run. */
export interface Tally {
  same: number;
  kept: number;
  unfilled: number;
  missingImages: number;
  /** Canonicals on another site, whose pages are marked as first there. */
  elsewhere: number;
  /** Canonicals that are no address a page could name. */
  unusableCanonicals: number;
}

/**
 * One page's writes, the places they fill, and the places left as they are
 * because their value is the same as the automatic one, or a person
 * already filled them.
 */
export interface Decision {
  writes: Record<string, unknown>;
  places: ImportTarget[];
  same: ImportTarget[];
  kept: ImportTarget[];
  neverServed: ImportTarget[];
  values: ReportedValues;
}

/** A decision that changes nothing yet. */
const undecided = (): Decision => ({
  writes: {},
  places: [],
  same: [],
  kept: [],
  neverServed: [],
  values: {},
});

/** What deciding one record's values needs about its page. */
interface Deciding {
  /** The site's own origins, a canonical on which names the page itself. */
  origins: readonly string[];
  /**
   * The group's fields holding a value the person may not read: never
   * empty places, so the import leaves them as they are.
   */
  unreadable: ReadonlySet<string>;
  record: ImportedRecord;
  page: Decided;
  templates: TemplateValues;
  tally: Tally;
  decision: Decision;
  /** Whether values the page's own code overrides are imported anyway. */
  includeNeverServed: boolean;
}

/**
 * What a text place answers with nothing typed in it, given every other
 * value the page keeps and the import writes: the resolver's own answer, so
 * a social title compared here falls back to the title the page would show.
 */
function automaticFor(
  place: Exclude<(typeof TEXT_PLACES)[number], "canonical">,
  page: ReadPage,
  decided: Readonly<Record<string, unknown>>
): string | undefined {
  const { [STORED[place]]: _left, ...others } = { ...page.seo, ...decided };
  return resolveOrder({ ...page.levels, page: typedPageLevel(others) })[place]
    ?.value;
}

/**
 * Whether a shared title or description falls back to a title or
 * description the person may not read: what it would show automatically
 * then can't be known from what they read, so it is never left automatic.
 */
function fallsBackUnseen(
  at: Deciding,
  place: Exclude<(typeof TEXT_PLACES)[number], "canonical">
): boolean {
  if (place === "socialTitle") return at.unreadable.has(STORED.title);
  if (place === "socialDescription") {
    return at.unreadable.has(STORED.description);
  }
  return false;
}

/** A place a person already filled with another value: kept, and counted. */
function keep(at: Deciding, place: ImportTarget): void {
  at.tally.kept++;
  at.decision.kept.push(place);
}

/**
 * Whether the page's code overrides `value`: its route's code sets that
 * place itself, to something else, so the stored value is not what the page
 * shows now, and importing it would change the page. What the page showed
 * before is unknown (a site's own code may have read the old field). Such a value is left out
 * unless the import includes them; one that agrees with the code is not
 * marked, since importing it changes nothing.
 */
function neverServed(
  at: Deciding,
  place: (typeof TEXT_PLACES)[number],
  value: string
): boolean {
  if (at.includeNeverServed || place === "canonical") return false;
  const fromCode = at.page.levels.code[place];
  return fromCode !== undefined && !same(fromCode, value);
}

/** Whether `value` is left out as one the page's code overrides, recorded on the page. */
function leftAsNeverServed(
  at: Deciding,
  place: (typeof TEXT_PLACES)[number],
  value: string
): boolean {
  if (!neverServed(at, place, value)) return false;
  at.decision.neverServed.push(place);
  return true;
}

/** Write `value` into `place`, unless it is typed already or is automatic. */
function decideText(at: Deciding, place: (typeof TEXT_PLACES)[number]): void {
  const raw = at.record.values[place];
  if (raw === undefined) return;
  // An address is no template: its percent escapes are not variables.
  const value =
    place === "canonical"
      ? raw
      : fillTemplate(raw, at.record.variables, {
          ...at.templates,
          title: at.record.sourceTitle ?? at.page.label,
        });
  if (value === undefined) {
    at.tally.unfilled++;
    return;
  }
  // The title and description the source holds, for the report.
  if (place === "title" || place === "description") {
    at.decision.values[place] = value;
  }
  if (at.unreadable.has(STORED[place])) {
    keep(at, place);
    return;
  }
  const current = textValue(at.page.seo[STORED[place]]);
  if (current !== undefined) {
    // Typed already: kept as typed, whether or not the source holds the
    // same value. Never reported as the same as automatic, which it is not,
    // nor as overridden by the code: a typed value wins over the route's code, so it
    // is what the page shows.
    keep(at, place);
    return;
  }
  if (leftAsNeverServed(at, place, value)) return;
  const automatic =
    place === "canonical"
      ? ownAddress(value, at.page, at.origins)
      : !fallsBackUnseen(at, place) &&
        same(value, automaticFor(place, at.page, at.decision.writes));
  if (automatic) {
    at.tally.same++;
    at.decision.same.push(place);
    return;
  }
  if (place === "canonical" && !placeCanonical(at, value)) return;
  at.decision.writes[STORED[place]] = value;
  at.decision.places.push(place);
}

/**
 * Whether an imported canonical can stand, as the page's head reads it
 * (`typedCanonical`): one on another site does where the page is marked as
 * having first appeared there, which the source's own canonical says it
 * did, so the mark is written beside it; one that is no address is left out.
 */
function placeCanonical(at: Deciding, value: string): boolean {
  const site = { productionAddresses: at.origins };
  if (typedCanonical(value, { ...site, elsewhere: false }) !== undefined) {
    return true;
  }
  if (typedCanonical(value, { ...site, elsewhere: true }) === undefined) {
    at.tally.unusableCanonicals++;
    return false;
  }
  at.decision.writes[CANONICAL_ELSEWHERE] = true;
  at.tally.elsewhere++;
  return true;
}

/** The id an image already chosen holds, as text, or none. */
function chosenImage(value: unknown): string | undefined {
  return idText(isRecord(value) ? value.id : value);
}

/** Write the share image, found in the media library, into an empty place. */
function decideImage(at: Deciding, images: ReadonlyMap<string, string>): void {
  const image = at.record.values.image;
  if (image === undefined) return;
  const id = "id" in image ? image.id : images.get(image.url);
  if (id === undefined) {
    at.tally.missingImages++;
    return;
  }
  if (at.unreadable.has(STORED.image)) {
    keep(at, "image");
    return;
  }
  const current = chosenImage(at.page.seo[STORED.image]);
  if (current !== undefined) {
    // Chosen already, as this image or another: kept as chosen.
    keep(at, "image");
    return;
  }
  at.decision.writes[STORED.image] = id;
  at.decision.places.push("image");
}

/** Hide the page where the source hid it; a page a person hid stays hidden. */
function decideHidden(at: Deciding): void {
  const hidden = at.record.values.hidden;
  if (hidden !== undefined && at.unreadable.has(STORED.hidden)) {
    keep(at, "hidden");
    return;
  }
  const current = at.page.seo[STORED.hidden] === true;
  // A type hidden whole hides the page already, and showing the type again
  // should show it: the page is left to the type.
  if (hidden === true && !current && at.page.levels.typeHidden === true) {
    at.tally.same++;
    at.decision.same.push("hidden");
  } else if (hidden === true && !current) {
    at.decision.writes[STORED.hidden] = true;
    at.decision.places.push("hidden");
  } else if (current && hidden !== undefined) {
    // Hidden by a person: kept so, whatever the source says.
    keep(at, "hidden");
  } else if (
    hidden === false &&
    at.page.levels.typeHidden !== true &&
    at.page.levels.code.hidden !== true
  ) {
    // Shown, as a page is where nothing hides it: the same as automatic.
    // A page its type or its route's code hides stays hidden, which the
    // import can't change, so it is not counted as the same.
    at.tally.same++;
    at.decision.same.push("hidden");
  }
}

/**
 * The values one record writes into its page: each into an empty place, a
 * value the same as the automatic one left automatic, a typed one kept.
 */
export function decide(
  record: ImportedRecord,
  page: Decided,
  templates: TemplateValues,
  images: ReadonlyMap<string, string>,
  tally: Tally,
  origins: readonly string[],
  unreadable: ReadonlySet<string>,
  includeNeverServed: boolean
): Decision {
  const at: Deciding = {
    includeNeverServed,
    origins,
    unreadable,
    record,
    page,
    templates,
    tally,
    decision: undecided(),
  };
  for (const place of TEXT_PLACES) decideText(at, place);
  decideImage(at, images);
  decideHidden(at);
  return at.decision;
}

/**
 * The plugin's own group's typed title and description that are the same as
 * the automatic ones, made automatic; every other value stays.
 */
export function tidyOwn(page: ReadPage, tally: Tally): Decision {
  const decision = undecided();
  for (const place of ["title", "description"] as const) {
    const current = textValue(page.seo[STORED[place]]);
    // What the page holds is what the report shows, so a value made
    // automatic again can be checked before it is.
    if (current !== undefined) decision.values[place] = current;
    if (current !== undefined && same(current, page.auto[place])) {
      decision.writes[STORED[place]] = "";
      decision.places.push(place);
      tally.same++;
    } else if (current !== undefined) {
      decision.kept.push(place);
    }
  }
  return decision;
}
