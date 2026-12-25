/**
 * The registry row updates Nextly's own start and upgrade make: `nextly migrate` and
 * `migrate:down` writing a recorded Single, a development start storing the plugin fields it merged
 * onto a Schema Builder entity, and the sync of the Singles defined in code. The run each belongs to
 * settles the workflows for every entity at once, or leaves them to the next start, so its rows are
 * written as they are: not judged against the other entities, not followed by a refresh, and
 * holding no schema lock of their own (`workflowsFollowRowWrite`).
 *
 * An update is known by its identity, held in this module and nowhere else: the mark is no property
 * of the update, no option and no type, so an update made elsewhere, or a copy of a marked one, is
 * judged as any other. Internal to core: exported from no package entry.
 *
 * @module domains/dynamic-collections/services/judged-by-run
 */
const updates = new WeakSet<object>();

/** Marks `update` as one of Nextly's own start or upgrade, and answers it. */
export function judgedByRun<T extends object>(update: T): T {
  updates.add(update);
  return update;
}

/** Whether `update` is one Nextly's own start or upgrade made (`judgedByRun`). */
export function isJudgedByRun(update: object): boolean {
  return updates.has(update);
}
