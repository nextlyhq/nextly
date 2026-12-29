/**
 * The read and the one write of the site's default header and footer, which
 * every path shares.
 *
 * The parts route, the guards, the starter seed and the render helpers all ask
 * what the settings Single names, so it is answered once, here, and the paths
 * cannot come to disagree about what "the default" means.
 *
 * @module default-layout/store
 */
import {
  PAGE_PARTS,
  sitePartDefaults,
  type PagePart,
  type StoredSiteParts,
} from "@nextlyhq/blocks-engine";
import type { Nextly } from "nextly";

import {
  asOverwrite,
  documentVersionOf,
  withVersionFrom,
} from "../document-version";

import { SITE_PART_FIELDS } from "./part-fields";
import { DEFAULT_LAYOUT_WRITE_CONTEXT } from "./settings-single";

/**
 * The Direct API surface these paths use, PICKED from the real type rather than
 * restated, so a test double cannot agree with a wrong description of it.
 */
export type DefaultLayoutDirectApi = Pick<
  Nextly,
  | "find"
  | "findByID"
  | "create"
  | "delete"
  | "update"
  | "findSingle"
  | "updateSingle"
  | "jobs"
>;

/** The RESOLVED slug: a host may rename the Single. */
export interface DefaultLayoutSlugs {
  readonly settings: string;
}

/** What the settings Single names, by id. */
export interface LayoutSettings {
  /**
   * The site's default header and footer as stored, each a component id or
   * None; a part with neither has not been chosen yet. Read into the default
   * each part draws by `sitePartDefaults`.
   */
  readonly parts: StoredSiteParts;
  /**
   * The settings document's version as read, which a write made from this
   * read sends back; absent when the document was never stored.
   */
  readonly rev: string | undefined;
}

/**
 * A relationship value as an id. A read at depth 0 answers the id; a populated
 * read answers the row, so both are accepted rather than trusting one shape.
 */
export function relationId(value: unknown): string | null {
  if (typeof value === "string" && value !== "") return value;
  if (typeof value === "object" && value !== null) {
    const id = (value as { id?: unknown }).id;
    if (typeof id === "string" && id !== "") return id;
  }
  return null;
}

/**
 * The settings Single's part defaults, read as the system.
 *
 * Read WITHOUT creating the document (`createIfMissing: false`). A plain Single
 * read creates a missing document, which would make every reader here a
 * writer, a page render among them. A site whose settings were never stored
 * answers every part as not chosen, which every caller already reads as "no
 * default". The one writer, `writeLayoutSettings`, still creates the document
 * when it is missing: a Single update does.
 */
export async function readLayoutSettings(
  nextly: Pick<DefaultLayoutDirectApi, "findSingle">,
  slugs: DefaultLayoutSlugs
): Promise<LayoutSettings> {
  const doc: Record<string, unknown> | null = await nextly.findSingle({
    slug: slugs.settings,
    depth: 0,
    overrideAccess: true,
    createIfMissing: false,
    // Both identity channels cleared, as every system read a published page
    // makes clears them: an omitted one is filled from the instance's own
    // defaults, so a reader booted with a user would hand that user to the
    // Single's read hooks, and a page render caches what this answers for
    // every visitor.
    user: undefined,
    req: undefined,
  });
  return {
    parts: storedSiteParts(doc),
    rev: documentVersionOf(doc),
  };
}

/** The site's stored part defaults, read off the settings document. */
function storedSiteParts(doc: Record<string, unknown> | null): StoredSiteParts {
  const { header, footer } = SITE_PART_FIELDS;
  return {
    defaultHeader: relationId(doc?.[header.component]),
    noDefaultHeader: doc?.[header.none] === true,
    defaultFooter: relationId(doc?.[footer.component]),
    noDefaultFooter: doc?.[footer.none] === true,
  };
}

/** A field the settings Single stores a part default in. */
type SitePartField = (typeof SITE_PART_FIELDS)[keyof typeof SITE_PART_FIELDS][
  | "component"
  | "none"];

/**
 * Write the settings Single, with the marker its guard admits.
 *
 * The only function that carries the marker, so the set of sanctioned writers
 * is the set of callers of this function. `from` is the read the write was
 * decided on: the write sends its version, so a change to the settings made
 * since refuses the write rather than being overwritten. Settings never
 * stored have no version, and nothing to overwrite, so the first write says
 * it sets them whatever is there. `"overwrite"` is a write that sets its
 * values whatever the settings hold, decided on no read of them.
 */
export async function writeLayoutSettings(
  nextly: Pick<DefaultLayoutDirectApi, "updateSingle">,
  slugs: DefaultLayoutSlugs,
  from: LayoutSettings | "overwrite",
  data: Partial<Record<SitePartField, string | boolean | null>>
): Promise<void> {
  await nextly.updateSingle({
    slug: slugs.settings,
    data:
      from === "overwrite" || from.rev === undefined
        ? asOverwrite(data)
        : withVersionFrom(data, from.rev),
    overrideAccess: true,
    context: { ...DEFAULT_LAYOUT_WRITE_CONTEXT },
  });
}

/**
 * The site's defaults as one string, for a cached judgement that depends on
 * what pages following the site draw: each part's own default, read by
 * `sitePartDefaults`, the reading the page route draws from, so the string
 * changes exactly when what a part's default names does.
 */
export function defaultsFingerprint(settings: LayoutSettings): string {
  const own = sitePartDefaults(settings.parts, null);
  return [
    ...PAGE_PARTS.map(part => {
      const chosen = own[part];
      return `${part}:${chosen === null ? "" : chosen.kind === "none" ? "none" : chosen.id}`;
    }),
  ].join("|");
}

/** What the site's default for one part is set to: a component, or None. */
export type SitePartValue =
  | { readonly kind: "component"; readonly id: string }
  | { readonly kind: "none" };

/**
 * The settings fields one part's default is stored in, for `value`: both
 * together, so a part never names a component and None at once. `null`
 * clears both, the part not chosen.
 */
export function sitePartFields(
  part: PagePart,
  value: SitePartValue | null
): Partial<Record<SitePartField, string | boolean | null>> {
  const fields = SITE_PART_FIELDS[part];
  return {
    [fields.component]: value?.kind === "component" ? value.id : null,
    [fields.none]: value?.kind === "none",
  };
}

/**
 * Set the site's default for `part`, through the one marked write.
 *
 * Both of the part's fields are written together, so a part is never left
 * naming a component and None at once. `from` is the read the choice was
 * made on, as for {@link writeLayoutSettings}. Who may choose it, and whether
 * the component may be chosen, is the caller's to check first.
 */
export async function writeSitePartDefault(
  nextly: Pick<DefaultLayoutDirectApi, "updateSingle">,
  slugs: DefaultLayoutSlugs,
  from: LayoutSettings | "overwrite",
  part: PagePart,
  value: SitePartValue
): Promise<void> {
  await writeLayoutSettings(nextly, slugs, from, sitePartFields(part, value));
}
