/**
 * The caller an entry write is made as, as a plugin field type's validator
 * is told it (`PluginFieldWrite.caller`).
 *
 * Built from the write's own reader: the user, the API key's scope and
 * `overrideAccess` the write is judged by, and the grants it already
 * resolved. Nobody signed in is asked by the Public role's grants. Its `can` asks the one decision a plugin route's
 * `ctx.caller.can` and a route's `requiredPermission` ask
 * (`callerMayPerform`), so a validator never judges a caller by rules of
 * its own.
 *
 * @module shared/lib/field-write-caller
 * @experimental
 */
import { holdsPermission } from "../../auth/access/actor";
import { actorForVisitor } from "../../auth/access/resolve-actor";
import { callerMayPerform } from "../../auth/access/route-gate-adapters";
import { effectiveCallerScope } from "../../auth/caller-scope";
import { currentPrincipal } from "../../auth/principal-scope";
import type { PluginFieldWriteCaller } from "../../plugins/contributions";

import type { VisitorGrantsLoader } from "./field-level-registry";
import type { IssueReader } from "./unreadable-field-issues";

/**
 * The reader a write is judged by, and where a visitor's Public grants are
 * read: the asking service's own loader (`fieldRuleVisitor`), as its gates
 * read them. Absent, the process's Public role.
 */
export type FieldWriteReader = IssueReader & {
  readonly visitor?: VisitorGrantsLoader;
};

/** The key the reader is judged by, if any, as the write's own gate reads it. */
function scopeOf(reader: IssueReader) {
  const id = reader.user?.id;
  return effectiveCallerScope(
    reader.authenticatedScope,
    typeof id === "string" ? id : undefined
  );
}

/** Which kind of caller the reader is. */
function kindOf(reader: IssueReader): PluginFieldWriteCaller["kind"] {
  // Trusted code is let through by every check, as the write's own access
  // lets it through.
  if (reader.overrideAccess === true) return "system";
  if (scopeOf(reader)?.actorType === "apiKey") {
    return "apiKey";
  }
  if (typeof reader.user?.id === "string" && reader.user.id !== "") {
    return "user";
  }
  return currentPrincipal() === null ? "visitor" : "principal";
}

/** The caller the write `reader` describes is made as. */
export function fieldWriteCaller(
  reader: FieldWriteReader,
  /**
   * The write's transaction, where the validation runs inside one: `can` is
   * answered on it, so a validator asking it waits on no pooled connection
   * the transaction holds.
   */
  executor?: unknown
): PluginFieldWriteCaller {
  const kind = kindOf(reader);
  return {
    kind,
    async can(action: string, resource: string): Promise<boolean> {
      if (kind === "system") return true;
      // Nobody signed in holds what the Public role grants, read where the
      // service's own gates read it, on the write's transaction.
      if (kind === "visitor") {
        const visitor =
          reader.visitor === undefined
            ? await actorForVisitor(executor === undefined ? {} : { executor })
            : await reader.visitor(executor);
        return holdsPermission(visitor, action, resource);
      }
      if (kind !== "user" && kind !== "apiKey") return false;
      const userId = typeof reader.user?.id === "string" ? reader.user.id : "";
      // The roles the write already resolved, so the answer reads no row
      // inside its transaction where it has them.
      const roles = (await reader.grants?.())?.roles;
      return callerMayPerform(
        scopeOf(reader),
        action,
        resource,
        { id: userId, ...(roles === undefined ? {} : { roles }) },
        executor === undefined ? {} : { executor }
      );
    },
  };
}
