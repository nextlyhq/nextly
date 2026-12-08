/**
 * The parts every notice about a document shares, whichever area records it: the subject id that
 * names the document, its page in the admin while it exists, the person the notice is shown to,
 * and the account that acted, named as it is when the notice is shown.
 *
 * A workflow's notices and a lock takeover's both name a document and a person who acted, so each
 * answers these questions here rather than with a copy of its own.
 *
 * @module services/lib/document-notices
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import { container } from "../../di/container";
import { databaseRunAs } from "../../domains/jobs/jobs-runner";
import { NextlyError } from "../../errors";
import { resolveRunAs } from "../../shared/lib/resolve-run-as";
import type { ReadCaller } from "../dashboard/readable-resources";

import { existingDocumentIds } from "./readable-documents";

/** A document as a notice names it: a collection's entry or a Single, by its slug and id. */
export interface DocumentSubject {
  scopeKind: "collection" | "single";
  scopeSlug: string;
  entryId: string;
}

/** What a notice keeps of whoever acted: a name for a key, the account of a person. */
export interface NamedActor {
  /** Who acted, by name, or null where no name is known. */
  actor: string | null;
  /** The account of a person who acted, named when the notice is shown. */
  actorUserId?: string;
}

/**
 * A document as a notice's subject: its kind, its collection and its id, joined. Neither the kind
 * nor a slug holds a colon, so the id is everything after the second.
 */
export function documentSubjectId(document: DocumentSubject): string {
  return `${document.scopeKind}:${document.scopeSlug}:${document.entryId}`;
}

/** A subject id read back into the document it names; null for one that names none. */
export function documentOf(subjectId: string): {
  kind: "collection" | "single";
  slug: string;
  entryId: string;
} | null {
  const [kind, slug, ...id] = subjectId.split(":");
  if ((kind !== "collection" && kind !== "single") || !slug || id.length === 0)
    return null;
  return { kind, slug, entryId: id.join(":") };
}

/** What a notice calls an actor whose account is gone. */
const FORMER_USER = "A former user";

/** The names of the accounts `ids` names, as they are now; an account that is gone has none. */
export async function actorNames(
  adapter: DrizzleAdapter,
  ids: readonly (string | undefined)[]
): Promise<Map<string, string | null>> {
  const wanted = [
    ...new Set(ids.filter((id): id is string => id !== undefined)),
  ];
  if (wanted.length === 0) return new Map();
  const rows = await adapter.select<{ id: string; name: string | null }>(
    "users",
    {
      columns: ["id", "name"],
      where: { and: [{ column: "id", op: "IN", value: wanted }] },
    }
  );
  return new Map(rows.map(row => [row.id, row.name]));
}

/** A notice's snapshot with its actor named from the account, or as a former user once it is gone. */
export function withActorNamed<TData extends NamedActor>(
  data: TData,
  names: ReadonlyMap<string, string | null>
): TData {
  if (data.actorUserId === undefined) return data;
  return {
    ...data,
    actor: names.has(data.actorUserId)
      ? (names.get(data.actorUserId) ?? null)
      : FORMER_USER,
  };
}

/**
 * The documents that still exist, each with its edit page in the admin: one read per collection
 * for a page of notices, and one per Single. A document deleted since has none, and its notice
 * says so.
 */
export async function documentNoticeLinks(
  subjectIds: readonly string[]
): Promise<Map<string, string>> {
  const { collections, singles } = subjectsBySlug(subjectIds);
  return new Map([
    ...(await collectionLinks(collections)),
    ...(await singleLinks(singles)),
  ]);
}

/** Each kind's subjects, by slug and then entry id. */
type SubjectsBySlug = Map<string, Map<string, string>>;

/** The subjects that name a document, grouped by kind and slug; any other is left out. */
function subjectsBySlug(subjectIds: readonly string[]): {
  collections: SubjectsBySlug;
  singles: SubjectsBySlug;
} {
  const collections: SubjectsBySlug = new Map();
  const singles: SubjectsBySlug = new Map();
  for (const subjectId of subjectIds) {
    const document = documentOf(subjectId);
    if (document === null) continue;
    const of = document.kind === "collection" ? collections : singles;
    const ids = of.get(document.slug) ?? new Map<string, string>();
    ids.set(document.entryId, subjectId);
    of.set(document.slug, ids);
  }
  return { collections, singles };
}

/** The collection documents that still exist, each with its edit page. */
async function collectionLinks(
  collections: SubjectsBySlug
): Promise<Array<[string, string]>> {
  const links: Array<[string, string]> = [];
  for (const [slug, ids] of collections) {
    for (const entryId of await stillExisting(slug, [...ids.keys()])) {
      const subjectId = ids.get(entryId);
      if (subjectId)
        links.push([subjectId, `/admin/collections/${slug}/${entryId}`]);
    }
  }
  return links;
}

/**
 * The Singles that still exist, each with its page. A Single is one document: the notice names it
 * while its id is the Single's own, and a Single deleted and made again is another document.
 */
async function singleLinks(
  singles: SubjectsBySlug
): Promise<Array<[string, string]>> {
  const links: Array<[string, string]> = [];
  for (const [slug, ids] of singles) {
    const live = await liveSingleId(slug);
    const subjectId = live === null ? undefined : ids.get(live);
    if (subjectId) links.push([subjectId, `/admin/singles/${slug}`]);
  }
  return links;
}

/**
 * The id of the Single `slug`'s document, read without creating it; null where there is none.
 * Loaded when asked: the Singles service imports the versions domain, which imports this one.
 */
export async function liveSingleId(slug: string): Promise<string | null> {
  const { resolveSingleDocumentId } = await import(
    "../../domains/singles/services/single-document-access"
  );
  try {
    return await resolveSingleDocumentId(slug);
  } catch (error) {
    if (NextlyError.isNotFound(error)) return null;
    throw error;
  }
}

/**
 * Which of `entryIds` still exist in the collection `slug`, whoever asks: none once the collection
 * itself is gone, whose documents went with it.
 */
async function stillExisting(
  slug: string,
  entryIds: readonly string[]
): Promise<Set<string>> {
  try {
    return await existingDocumentIds(slug, entryIds);
  } catch (error) {
    if (NextlyError.isNotFound(error)) return new Set();
    throw error;
  }
}

/** What a notice says of a document deleted since. */
export const DOCUMENT_GONE = "The document has since been deleted.";

/**
 * The person `userId` as the read path judges them, for the notices shown to them: null for an
 * account that is gone or deactivated, which is told nothing.
 */
export async function noticeReader(
  userId: string
): Promise<ReadCaller["user"] | null> {
  const adapter = container.get<DrizzleAdapter>("adapter");
  const resolved = await resolveRunAs(databaseRunAs(adapter), userId);
  if (!resolved.ok || resolved.user === null) return null;
  return resolved.user;
}
