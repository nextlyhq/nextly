/**
 * Reading and changing the site's AI access setting.
 *
 * Read: the level in force, the level stored, the switch holding it at Off,
 * and when it last changed ({@link readAIAccess}); and the level in force
 * alone, which everything that decides what an agent may do asks
 * ({@link effectiveAIAccessLevel}).
 *
 * Changed only by {@link changeAIAccess}, the one writer: there is no config
 * key, Direct API call, operation or CLI command that writes the setting, so
 * a person in the admin is the only way it moves. A change is refused while
 * the AI lock holds the level at Off, before anything is read or written.
 * Otherwise it is made as every AI setting's change is
 * (`ai-setting-change`): recorded in the activity log and emailed to every
 * owner in the transaction that moves it.
 *
 * @module domains/command-door/ai-access-setting
 * @experimental
 */

import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";

import type { RequestActor } from "../../auth/request-actor";
import { NextlyError } from "../../errors/nextly-error";
import { AI_ACCESS_LEVEL_LABELS, type AIAccessLevel } from "../ai/ai-contract";
import { aiLockRecorded, aiLockSourceOfBoot } from "../ai/ai-switch";
import type { MetaService } from "../meta/services/meta-service";

import {
  AI_ACCESS_META_KEY,
  aiAccessLockOf,
  aiAccessStateOf,
  storedAIAccessOf,
  type AIAccessLock,
  type AIAccessState,
} from "./ai-access-level";
import {
  changeStoredSetting,
  type SettingChangeStore,
} from "./ai-setting-change";

/** The switch holding the level at Off on this site now, or null. */
function currentLock(): AIAccessLock | null {
  return aiAccessLockOf(aiLockSourceOfBoot());
}

/**
 * How the setting reads now.
 *
 * @experimental
 */
export async function readAIAccess(
  meta: Pick<MetaService, "getEntry">
): Promise<AIAccessState> {
  const lockedBy = currentLock();
  const entry = await meta.getEntry(AI_ACCESS_META_KEY);
  return aiAccessStateOf(storedAIAccessOf(entry), lockedBy);
}

/**
 * The level in force now, and the switch holding it at Off. Under the lock
 * it is Off with no database read; otherwise it is the stored level, read
 * on every call, so a change applies to the next thing that asks.
 *
 * Off, too, with no database read, while no boot has decided the lock: a
 * config's `ai: "off"` is known only once a boot has read the config, and
 * asked before then the answer must never be a level the config may forbid.
 *
 * @experimental
 */
export async function effectiveAIAccessLevel(
  meta: Pick<MetaService, "getEntry">
): Promise<Pick<AIAccessState, "level" | "lockedBy">> {
  const lockedBy = currentLock();
  const { level } =
    lockedBy === null && aiLockRecorded()
      ? await readAIAccess(meta)
      : aiAccessStateOf(null, lockedBy);
  return { level, lockedBy };
}

/** One change a person asks for: from the level they saw, to another. */
export interface AIAccessChange {
  from: AIAccessLevel;
  to: AIAccessLevel;
}

/** What {@link changeAIAccess} reads and writes through. */
export interface AIAccessChangeDeps extends SettingChangeStore {
  /**
   * Writes the change's activity row on the change's own Drizzle handle, so
   * a row that cannot be written undoes the change. Called once per change
   * that moved the level, never for one that left it as it was.
   */
  recordChange: (
    change: AIAccessChange & { actor: RequestActor },
    db: unknown
  ) => Promise<void>;
  /**
   * Queues the owners' email on the change's own transaction, so it exists
   * only if the change commits. Called once per change that moved the level.
   */
  notifyOwners: (
    change: AIAccessChange & { at: Date; changeId: string },
    tx: TransactionContext
  ) => Promise<void>;
}

/**
 * Refuse a change while the AI lock holds the level at Off, naming the
 * switch: nothing in the admin or the API lifts it.
 */
function refuseUnderLock(lockedBy: AIAccessLock, change: AIAccessChange) {
  const where =
    lockedBy === `ai: "off"`
      ? `ai: "off" is set in the site's Nextly config`
      : `${lockedBy} is set where the site is deployed`;
  return NextlyError.conflict({
    reason: "state",
    message: `AI access is held at Off because ${where}, so it can't be changed here.`,
    logContext: { lockedBy, from: change.from, to: change.to },
  });
}

/**
 * Refuse a change made from a level that is no longer the stored one:
 * someone else changed it since the person read it.
 */
function refuseStale(current: AIAccessLevel, change: AIAccessChange) {
  return NextlyError.conflict({
    reason: "version",
    message: `AI access was changed to ${AI_ACCESS_LEVEL_LABELS[current]} by someone else. Reload to see it, then choose again.`,
    logContext: { current, from: change.from, to: change.to },
  });
}

/**
 * Change the level for `actor`, from the level they saw (`from`) to `to`.
 *
 * Refused while the AI lock holds it at Off, before anything is read or
 * written; then as {@link changeStoredSetting} makes any AI setting's change.
 * A level already at `to` changes and records nothing, and one other than
 * `from` is refused as changed by someone else.
 *
 * @experimental
 */
export async function changeAIAccess(
  deps: AIAccessChangeDeps,
  input: AIAccessChange & { actor: RequestActor; now?: Date }
): Promise<{ changed: boolean; state: AIAccessState }> {
  const lockedBy = currentLock();
  if (lockedBy !== null) throw refuseUnderLock(lockedBy, input);
  const { from, to, actor, now } = input;
  return changeStoredSetting(deps, {
    key: AI_ACCESS_META_KEY,
    value: { level: to },
    read: entry => aiAccessStateOf(storedAIAccessOf(entry), null),
    isAsked: current => current.level === to,
    isSeen: current => current.level === from,
    refuseStale: current => refuseStale(current.level, input),
    record: async ({ at, changeId }, tx) => {
      await deps.recordChange({ actor, from, to }, tx.getDrizzle());
      await deps.notifyOwners({ from, to, at, changeId }, tx);
    },
    actor,
    now,
  });
}
