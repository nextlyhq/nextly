/**
 * What each command that acts as a person needs that person to hold, as the admin would ask it of
 * them, so the gate can refuse a person who may not before the command reads or writes anything.
 *
 * A system permission is the grant the admin's own route asks for the same work, taken from the
 * one policy both read (`SYSTEM_WRITE_POLICY`, `WEBHOOK_DRAIN_GRANT`), so the two never disagree;
 * a collection's or a Single's is asked through the access gate, its code-defined rule included
 * (`permitted.ts`). The two workflow
 * commands are judged per collection and Single by the commands themselves, since what they may
 * list or move depends on which ones hold stranded documents: their entry needs nothing here.
 * The three trash commands are judged per collection by the trash, as REST judges them, since
 * which collection a restore reaches is known only once its record is read: theirs need nothing
 * here either.
 *
 * Every command that acts as a person has an entry; a test holds the two lists to each other.
 *
 * Light, as the classification beside it: it imports no database code.
 *
 * @module cli/local-owner/command-needs
 * @experimental
 */
import {
  SYSTEM_WRITE_POLICY,
  WEBHOOK_DRAIN_GRANT,
  type SystemPermission,
} from "../../domains/auth/system-write-policy";
import type { AccessOperation } from "../../services/access/types";

import type { RunTarget } from "./setup-only";

/** A permission a command needs. */
export type CommandNeed =
  /** A system grant: any one of these permissions, each spelled as stored (`delete-media`). */
  | { kind: "system"; anyOf: readonly SystemPermission[] }
  /** An action on a collection or a Single, asked through its gate. */
  | {
      kind: "entity";
      /** Any action the entity's gate judges, its code-defined rules included. */
      action: AccessOperation;
      entity: { kind: "collection" | "single"; slug: string };
      /**
       * The languages the command writes: one it names, kept under that name; the exact names it
       * will write, where it has read them; every language where it says none.
       */
      languages?: string | readonly string[];
      someEntries?: never;
    }
  /**
   * A read of a collection that a read rule's filter meets too: the person may read the entries it
   * matches. Only for work whose every read goes through a handle checked as that person, which
   * applies the filter itself: whatever is shown (the entries, their total, the cursor, one entry
   * by its ID) comes from that handle, and nothing from a read of the command's own. A read of a
   * collection alone: a write under a filter names no entry here to hold to it, and a Single has
   * no entries to narrow.
   */
  | {
      kind: "entity";
      action: "read";
      entity: { kind: "collection"; slug: string };
      languages?: string | readonly string[];
      someEntries: true;
    };

/** The options a command's needs may depend on, as Commander parsed them. */
type CommandOptions = Readonly<Record<string, unknown>>;

/** What the running command has said about its work before connecting. */
export interface RunFacts {
  target?: RunTarget;
}

/** A grant the admin's routes ask, as a need: one permission, or any one of several. */
const system = (
  grant: SystemPermission | { readonly anyOf: readonly SystemPermission[] }
): CommandNeed => ({
  kind: "system",
  anyOf: "anyOf" in grant ? grant.anyOf : [grant],
});

/** The permission a change to the site's structure needs. */
const STRUCTURE = system(SYSTEM_WRITE_POLICY.fieldGroups.update);

/**
 * `i18n:restore`'s need at the gate: an update of the entity it chose to restore into, which it
 * declares before connecting, Builder-made entities included, in the language `--locale` names.
 * Without `--locale` the languages it would write are the archive's, which only the command reads:
 * it judges them itself, before it writes any (`i18n-restore.ts`), so the gate asks nothing a
 * broader guess would refuse. A field group's archive restores into every entity using it, a
 * change to the site's structure, so it needs `update-settings`; a restore that named no entity
 * is held to that too, never let through on a guess from the slug.
 */
function restoreNeeds(options: CommandOptions, run: RunFacts): CommandNeed[] {
  const target = run.target;
  if (target === undefined || target.kind === "fieldGroup") return [STRUCTURE];
  if (typeof options.locale !== "string" || options.locale === "") return [];
  return [
    {
      kind: "entity",
      action: "update",
      entity: { kind: target.kind, slug: target.slug },
      languages: options.locale,
    },
  ];
}

/**
 * What the admin's job routes ask of whoever reports or runs background work: there is no read
 * permission of its own (`api/jobs-list-route.ts`).
 */
const BACKGROUND_WORK = system({
  action: "manage",
  resource: "background-jobs",
});

/** Each command that acts as a person, by its words, and what it needs. */
export const COMMAND_NEEDS: Readonly<
  Record<string, (options: CommandOptions, run: RunFacts) => CommandNeed[]>
> = {
  // Plugins' durable event deliveries are background work: reported and abandoned by whoever
  // manages it in the admin.
  // Judged by core's own key test, as the AI settings' Test my key judges it: "Manage AI
  // settings", spelled by the package that provides AI, never by core.
  "ai test": () => [],
  // Judged where each part is asked: core's AI status for anyone, its settings summary and the
  // settings operations with "Manage AI settings", spelled by the package that provides AI.
  "ai setup": () => [],
  "ai status": () => [],
  "events abandon": () => [BACKGROUND_WORK],
  "events report": () => [BACKGROUND_WORK],
  "i18n:restore": restoreNeeds,
  // Removing thumbnails and sizes deletes media files; reindexing rewrites the media records.
  "media orphans": () => [system(SYSTEM_WRITE_POLICY.media.delete)],
  "media remove-sizes": () => [system(SYSTEM_WRITE_POLICY.media.delete)],
  "media reindex-usage": () => [system(SYSTEM_WRITE_POLICY.media.update)],
  // Stores admin thumbnails and records them on media items: an update.
  "media make-thumbnails": () => [system(SYSTEM_WRITE_POLICY.media.update)],
  // Judged per collection by the trash itself, as REST judges them: which collections' deleted
  // entries the person may read, and `restore-<collection>` or `empty-<collection>` once the
  // record or collection is known, which only the command reads.
  "trash empty": () => [],
  "trash list": () => [],
  "trash restore": () => [],
  // The retention pass the admin's drain route runs, held to that route's grant.
  "webhooks:prune": () => [system(WEBHOOK_DRAIN_GRANT)],
  // Judged per collection and Single by the commands themselves.
  "workflow:move-stranded": () => [],
  "workflow:stranded": () => [],
};
