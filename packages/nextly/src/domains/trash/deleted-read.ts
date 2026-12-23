/**
 * Whether a caller may read the deleted entries of a collection: the one
 * question the trash asks before it shows anything of a collection, a value
 * or its name, to a caller other than trusted code. A listing asks it of each
 * collection of what a deletion took; a restore, its preview and a delete's
 * refusal ask it before naming one, so all of them answer alike.
 *
 * @module domains/trash/deleted-read
 */
import type { AuthenticatedScope } from "../../auth/authenticated-scope";
import {
  readAccessCaller,
  type ReadAccessCaller,
} from "../../auth/entity-read-access";
import type { UserContext } from "../collections/services/collection-types";
import { mayReadDeletedDocument } from "../content-events/deleted-document-access";

/** Who asks, as the trash and a delete know them. */
export interface DeletedReadCaller {
  /** Trusted server code: shown everything, asked nothing. */
  overrideAccess?: boolean;
  user?: UserContext;
  authenticatedScope?: AuthenticatedScope;
}

/** `caller` as the read decision takes it. */
export function deletedReaderOf(caller: DeletedReadCaller): ReadAccessCaller {
  return readAccessCaller({
    // An anonymous caller is refused by every decision this is handed to.
    user: caller.user ?? { id: "" },
    ...(caller.authenticatedScope === undefined
      ? {}
      : { authenticatedScope: caller.authenticatedScope }),
  });
}

/**
 * Whether `caller` may read deleted entries of a collection, by its slug;
 * undefined for trusted code, which is shown everything and asked nothing.
 */
export function mayReadDeletedOf(
  caller: DeletedReadCaller
): ((slug: string) => Promise<boolean>) | undefined {
  if (caller.overrideAccess === true) return undefined;
  const reader = deletedReaderOf(caller);
  return slug => mayReadDeletedDocument({ kind: "collection", slug }, reader);
}
