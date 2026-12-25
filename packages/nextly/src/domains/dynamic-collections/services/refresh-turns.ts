/**
 * The turns the workflow refreshes of one process take (`refreshAfterBuilderSave`): one at a time, in
 * the order they were asked for, each reading the rows once those before it have ended. Another
 * process's judgement is its own.
 *
 * No refresh waits on one that waits on it:
 * - one asked for by a flow that holds a transaction open does not wait, since the one before it may
 *   need the connection, or the rows, that transaction holds;
 * - one asked for from inside a refresh (a hook that writes a registry row) is a part of it;
 * - a refresh takes no schema lock, so one whose save holds that lock may wait for it.
 * And none waits longer than `TURN_WAIT_MS`, so a refresh that never ends holds up no other for good.
 *
 * Two that run side by side for one of these reasons are told apart by number (`startReading`): one
 * that started to read the rows before the refresh that published last did publishes nothing. So of
 * the refreshes of this process, the judgement published last is of the newest rows. A development
 * reload of the configuration publishes outside both, since it alone holds the new configuration.
 *
 * @module domains/dynamic-collections/services/refresh-turns
 */
import { AsyncLocalStorage } from "node:async_hooks";

import { processGlobal } from "../../../shared/process-global";

/** The longest a refresh waits for those before it, in milliseconds. */
const TURN_WAIT_MS = 30_000;

const turns = processGlobal("workflowRefreshTurns", () => ({
  /** Resolves once the refresh asked for last has ended, however it ended; null while none runs. */
  last: null as Promise<void> | null,
  inside: new AsyncLocalStorage<true>(),
  /** The number of the refresh that started to read the rows last, and of the one published last. */
  reading: 0,
  published: 0,
  /** Whether a judgement that changed the workflows was published and no release check followed. */
  releasesOwed: false,
}));

/** Run `refresh` in its turn. It answers, or throws, to its own caller alone. */
export async function refreshInTurn(
  adapter: { transactionOpenInFlow(): boolean },
  refresh: () => Promise<void>,
  warn: (message: string) => void,
  waitMs: number = TURN_WAIT_MS
): Promise<void> {
  if (turns.inside.getStore() === true || adapter.transactionOpenInFlow()) {
    return refresh();
  }
  const before = turns.last;
  let end = () => {};
  const ended = new Promise<void>(resolve => {
    end = resolve;
  });
  turns.last = ended;
  try {
    if (before !== null && !(await endedWithin(before, waitMs))) {
      warn(
        `A refresh of the review workflows waited ${String(waitMs / 1000)} seconds for an earlier one that is still running, and goes ahead beside it. The judgement of the newer rows is the one kept.`
      );
    }
    await turns.inside.run(true, refresh);
  } finally {
    if (turns.last === ended) turns.last = null;
    end();
  }
}

/** Whether `ended` resolved within `ms`. */
async function endedWithin(ended: Promise<void>, ms: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const elapsed = new Promise<boolean>(resolve => {
    timer = setTimeout(() => resolve(false), ms);
  });
  const inTime = await Promise.race([ended.then(() => true), elapsed]);
  clearTimeout(timer);
  return inTime;
}

/**
 * A refresh's place among those of this process, by when it started to read the rows: asked for right
 * before it reads the configuration and the rows.
 */
export function startReading() {
  turns.reading += 1;
  return placeOf(turns.reading);
}

/** The place of the refresh that published last. */
export function publishedLast() {
  return placeOf(turns.published);
}

function placeOf(number: number) {
  /** Whether no refresh that started to read later has published. */
  const isNewest = () => number >= turns.published;
  return {
    isNewest,
    /** Notes that this refresh published, and whether that changed the workflows in force. */
    published(changed: boolean): void {
      turns.published = number;
      turns.releasesOwed ||= changed;
    },
    /**
     * Whether this refresh is the one to check the scheduled releases again: it is the newest, and
     * it or one it overtook changed the workflows. True once for those changes.
     */
    takesReleaseCheck(): boolean {
      if (!isNewest() || !turns.releasesOwed) return false;
      turns.releasesOwed = false;
      return true;
    },
  };
}
