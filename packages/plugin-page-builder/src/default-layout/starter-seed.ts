/**
 * The starter header and footer a fresh site's first seed creates, and their
 * removal when the seed fails part-way.
 *
 * Created published, each marked for its area ("Use as: Header" / "Footer"),
 * under the first titles and slugs no component holds, by the same first-free
 * rule the set's own name takes. What the seed records about them, and when it
 * creates them at all, is `ensure-default`'s and `starter-record`'s.
 *
 * The header's page links are one Menu holding the published pages the site
 * has when the seed runs, oldest first (`starterHeaderPageIds`), read once
 * before anything is created: the design "Create a header" makes too
 * (`starterDocument`).
 *
 * @module default-layout/starter-seed
 */
import type { LIST_ISSUE_CODES } from "@nextlyhq/blocks-engine";
import { NextlyError } from "@nextlyhq/plugin-sdk";

import { starterSlug, starterTitle, type StarterArea } from "./seed-names";
import { HEADER_PAGE_LINKS, starterDocument } from "./starter-documents";
import {
  starterFingerprint,
  type StarterComponents,
  type StarterRecordStore,
} from "./starter-record";
import { relationId, type DefaultLayoutDirectApi } from "./store";
import { takenNames } from "./taken-names";

/**
 * How many slugs a starter component tries when the database refuses one the
 * scan saw as free (MySQL compares slugs without case or accents). Bounded,
 * so the run fails rather than looping; the sweep tries again later.
 */
const SLUG_ATTEMPTS = 5;

/** What the seed needs to make a starter, from the installed plugin. */
export interface StarterParts {
  /** The RESOLVED collection components are stored in. */
  readonly components: string;
  /** Where the starter is recorded, and claimed between racing runs. */
  readonly record: StarterRecordStore;
  /** Delete a component this run created and nothing places, as the system. */
  readonly removeComponent: (
    nextly: Pick<DefaultLayoutDirectApi, "delete" | "find">,
    id: string
  ) => Promise<void>;
}

/** What creating the starter needs. */
export interface StarterSeedDeps {
  readonly nextly: DefaultLayoutDirectApi;
  readonly starter: StarterParts;
  /** The RESOLVED pages collection the starter's links list. */
  readonly pagesSlug: string;
  readonly warn: (message: string, meta?: Record<string, unknown>) => void;
}

/**
 * Create the starter footer and then the header, answering what to record.
 * A failure after the footer was created removes it before rethrowing, so
 * a failed call leaves no component behind.
 *
 * The footer first, as the one the site may refuse: a seed refused before
 * anything is created writes nothing, where one refused after a component
 * was made would write that component and its removal at every start that
 * tries again.
 */
export async function createStarterComponents(
  deps: StarterSeedDeps
): Promise<StarterComponents> {
  const taken = await takenNames(deps.nextly, deps.starter.components);
  const pages = await starterHeaderPageIds(deps.nextly, deps.pagesSlug);
  const footer = await createStarterFooter(deps, taken, pages);
  try {
    const header = await createStarterComponent(deps, "header", taken, pages);
    return { header, footer };
  } catch (error) {
    await removeStarterComponents(deps, [footer.id]);
    throw error;
  }
}

/** The refusal of a list that names a field visitors may not see. */
const LIST_FIELD_PROTECTED: keyof typeof LIST_ISSUE_CODES =
  "list-field-protected";

/**
 * Whether `error` refuses a document because a list in it names a field
 * visitors may not see: the components store's own judgement, read from the
 * refusal rather than made again here.
 */
function refusesHiddenListField(error: unknown): boolean {
  if (!NextlyError.isValidation(error)) return false;
  const listed = (error.publicData as { errors?: unknown } | undefined)?.errors;
  return (
    Array.isArray(listed) &&
    listed.some(
      issue =>
        (issue as { code?: unknown } | null)?.code === LIST_FIELD_PROTECTED
    )
  );
}

/**
 * The starter footer: as designed, or, where the site refuses its Pages
 * column's list because visitors may not read the pages collection, without
 * that column. Such a list would show visitors nothing, and the refusal is
 * made before anything is written, so the second try is the only write.
 */
async function createStarterFooter(
  deps: StarterSeedDeps,
  taken: { titles: Set<string>; slugs: Set<string> },
  pageIds: readonly string[]
): Promise<{ id: string; fingerprint: string }> {
  try {
    return await createStarterComponent(deps, "footer", taken, pageIds);
  } catch (error) {
    if (!refusesHiddenListField(error)) throw error;
    return createStarterComponent(deps, "footer", taken, pageIds, {
      withPagesColumn: false,
    });
  }
}

/**
 * Remove components a seed created, best effort: each failure is logged,
 * never thrown, so the caller rethrows the failure that sent it here.
 */
export async function removeStarterComponents(
  deps: Pick<StarterSeedDeps, "nextly" | "starter" | "warn">,
  ids: readonly string[]
): Promise<void> {
  for (const id of ids) {
    await deps.starter
      .removeComponent(deps.nextly, id)
      .catch((error: unknown) => {
        deps.warn(
          "[page-builder] a starter component from a seed that did not finish could not be removed; delete it by hand",
          {
            component: id,
            error: error instanceof Error ? error.message : String(error),
          }
        );
      });
  }
}

/**
 * The pages a starter header's Menu links to: the site's published pages,
 * at most as many as the header shows, oldest first (ties in id order), as
 * a visitor read them in the list of pages the starter held before. Read
 * as the system, ids only, whoever makes the header: each link's title and
 * address are read as the visitor when the page is drawn.
 */
export async function starterHeaderPageIds(
  nextly: Pick<DefaultLayoutDirectApi, "find">,
  pagesSlug: string
): Promise<string[]> {
  const found = await nextly.find({
    collection: pagesSlug,
    status: "published",
    sort: "createdAt",
    limit: HEADER_PAGE_LINKS,
    depth: 0,
    select: { id: true },
    overrideAccess: true,
  });
  return found.items.flatMap(item => {
    const id = relationId(item);
    return id === null ? [] : [id];
  });
}

/** One starter component, created under the first free title and slug. */
async function createStarterComponent(
  deps: StarterSeedDeps,
  area: StarterArea,
  taken: { titles: Set<string>; slugs: Set<string> },
  pageIds: readonly string[],
  options: Parameters<typeof starterDocument>[3] = {}
): Promise<{ id: string; fingerprint: string }> {
  const content = starterDocument(area, deps.pagesSlug, pageIds, options);
  const title = starterTitle(area, taken.titles);
  for (let attempt = 1; ; attempt += 1) {
    const slug = starterSlug(area, taken.slugs);
    try {
      const created = await deps.nextly.create({
        collection: deps.starter.components,
        data: { title, slug, area, content, status: "published" },
        overrideAccess: true,
      });
      const id = relationId(created.item);
      if (id === null) {
        throw new NextlyError({
          code: "INTERNAL_ERROR",
          publicMessage:
            "The starter header or footer was created but could not be identified.",
          logMessage: "create returned no usable id for a starter component",
          logContext: { reason: "starter-component-no-id", area },
        });
      }
      taken.titles.add(title);
      taken.slugs.add(slug);
      // What was stored, which is what a later published read answers.
      const stored = (created.item as { content?: unknown }).content;
      return {
        id,
        fingerprint: starterFingerprint(
          typeof stored === "object" && stored !== null ? stored : content
        ),
      };
    } catch (error) {
      if (!NextlyError.isCode(error, "DUPLICATE")) throw error;
      if (attempt >= SLUG_ATTEMPTS) throw error;
      taken.slugs.add(slug);
    }
  }
}
