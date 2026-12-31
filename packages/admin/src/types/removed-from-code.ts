/**
 * What the server says of a collection or Single removed from code: its
 * registry row says the app's code defines it, and the configuration no
 * longer declares it. Its entries can still be read, and every write to them
 * is refused until it is retired or declared again.
 *
 * The server adds these fields only to a removed entity's listing and schema
 * reads; absent means not removed.
 *
 * @module types/removed-from-code
 */

/** Where a removed entity's retirement stands, from which its next step follows. */
export type RemovedFromCodeState =
  /** Its tables exist and no migration drops it. */
  | { state: "not-dropped" }
  /** A written migration drops it, not applied yet; its main table exists. */
  | { state: "drop-pending"; migration: string }
  /**
   * An attempt to apply a migration that drops it stopped part way, or is
   * still running. The attempt may have dropped its main table already.
   */
  | { state: "attempt-stopped"; migration: string; mainTablePresent: boolean }
  /** An applied migration dropped its main table, and `nextly migrate` finishes the retirement. */
  | { state: "retirement-unfinished"; migration: string }
  /**
   * An applied migration dropped its main table; its registry row remains, and
   * `nextly migrate` does not remove it.
   */
  | { state: "half-retired" }
  /** Its main table is gone, and no migration took it. */
  | { state: "table-lost" }
  /**
   * It came from a plugin no longer in the configuration: kept until someone
   * chooses to drop it, and changed again once the plugin is added back.
   */
  | { state: "plugin-removed"; plugin: string }
  /** Any other state, for which no step is named here. */
  | { state: "other" };

/** The two fields a removed collection or Single carries. */
export interface RemovedFromCodeMark {
  /** True when the entity is removed from code. */
  removedFromCode?: boolean;
  /** Where its retirement stands, present when it is removed. */
  removedFromCodeState?: RemovedFromCodeState;
}
