/**
 * Who is told of work not yet published: where a document stands in review,
 * and what waits on it.
 *
 * @module auth/access/told-of-unpublished-work
 */
import { grantsWorkOn, worksOn } from "../../services/lib/permissions";
import {
  scopeGrants,
  scopeHoldsSuperAdmin,
  type AuthenticatedScope,
} from "../authenticated-scope";

/** Who asks, as a read names them. */
export interface WorkAsker {
  readonly overrideAccess?: boolean;
  readonly user?: { readonly id?: unknown };
  readonly authenticatedScope?: AuthenticatedScope;
}

/**
 * Whether `asker` is told of unpublished work in the collection or Single
 * `slug`. Trusted code is, and whoever works on it: a super-admin, a person
 * holding one of Nextly's preset roles, one whose other roles let them do more
 * with it than read it, and an API key that may. A role a plugin or the app
 * bases on a preset is judged by what it grants, as the site's own are.
 * Everybody else is told what a visitor is, since a site may give its customers
 * an account, a key or a role that only reads.
 */
export async function toldOfUnpublishedWork(
  slug: string,
  { overrideAccess, user, authenticatedScope: scope }: WorkAsker
): Promise<boolean> {
  if (overrideAccess === true) return true;
  if (scope?.actorType === "apiKey") {
    return (
      scopeHoldsSuperAdmin(scope) || grantsWorkOn(scopeGrants(scope), slug)
    );
  }
  return typeof user?.id === "string" && worksOn(user.id, slug);
}

/**
 * Those of `slugs` whose unpublished work `asker` is told of
 * ({@link toldOfUnpublishedWork}), in their order: what a list or a count of
 * such work over many collections and Singles looks at, so nothing is counted
 * for somebody it is not told to.
 */
export async function toldOfWorkIn(
  slugs: readonly string[],
  asker: WorkAsker
): Promise<string[]> {
  const told = await Promise.all(
    slugs.map(slug => toldOfUnpublishedWork(slug, asker))
  );
  return slugs.filter((_, at) => told[at]);
}
