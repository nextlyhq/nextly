/**
 * What waits beside core's held emails and webhook deliveries: the held bulk
 * and scheduled sends, by what their declarers call them ("1 newsletter"),
 * and each kind of side effect a plugin holds itself while the site is held
 * ("2 search pings"). Counted where each is kept: the held sends' rows, and
 * each plugin's own count.
 *
 * @module domains/environments/bulk-sends/waiting
 * @experimental
 */

import type { Logger } from "../../../shared/types";

import { declaredHeldKinds, heldSendWords, type HeldWords } from "./registry";
import { listHeldSends, type HeldSendMeta } from "./store";

/** One kind that waits, named by its declarer's words. @experimental */
export interface DeclaredWaiting {
  kind: "bulk-send" | "plugin";
  count: number;
  words: HeldWords;
}

/**
 * The held sends, counted by the words their kinds are called by, in the
 * order the first of each was held. Two kinds called the same are one count.
 */
async function heldSendsWaiting(
  meta: HeldSendMeta
): Promise<DeclaredWaiting[]> {
  const counts = new Map<string, DeclaredWaiting>();
  for (const send of await listHeldSends(meta)) {
    const words = heldSendWords(send.owner, send.kind);
    const counted = counts.get(words.one);
    if (counted === undefined) {
      counts.set(words.one, { kind: "bulk-send", count: 1, words });
    } else {
      counted.count += 1;
    }
  }
  return [...counts.values()];
}

/**
 * How long a plugin's count may take: the held banner and Settings ›
 * Environments wait on every count, so one that never answers must not hold
 * them.
 */
const PLUGIN_COUNT_DEADLINE_MS = 2_000;

/** `count`, or a refusal once the deadline passes without an answer. */
async function countWithin(count: () => Promise<number>): Promise<number> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () =>
        reject(
          new Error(`no answer within ${PLUGIN_COUNT_DEADLINE_MS / 1000}s`)
        ),
      PLUGIN_COUNT_DEADLINE_MS
    );
  });
  try {
    return await Promise.race([count(), late]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Each kind of side effect plugins hold that has any waiting. A plugin whose
 * count fails, or doesn't answer in time, is left out and logged: one
 * plugin's failure does not hide what waits elsewhere, nor hold it.
 */
async function pluginHeldWaiting(
  logger: Pick<Logger, "warn">
): Promise<DeclaredWaiting[]> {
  const counted = await Promise.all(
    declaredHeldKinds().map(async ({ owner, kind, declaration }) => {
      try {
        const count = await countWithin(() => declaration.count());
        return Number.isSafeInteger(count) && count > 0
          ? [{ kind: "plugin" as const, count, words: declaration.words }]
          : [];
      } catch (error) {
        logger.warn("A plugin's held side effects could not be counted.", {
          plugin: owner,
          kind,
          error: error instanceof Error ? error.message : String(error),
        });
        return [];
      }
    })
  );
  return counted.flat();
}

/**
 * The held sends and the plugins' held side effects that wait, each kind
 * with any.
 *
 * @experimental
 */
export async function declaredWaiting(deps: {
  meta: HeldSendMeta;
  logger: Pick<Logger, "warn">;
}): Promise<DeclaredWaiting[]> {
  const [sends, plugins] = await Promise.all([
    heldSendsWaiting(deps.meta),
    pluginHeldWaiting(deps.logger),
  ]);
  return [...sends, ...plugins];
}
