import type { SuperAdminEmailResult } from "@nextlyhq/plugin-sdk";

import type { ProviderChange, SeenSet } from "./provider-changes";

/**
 * The notices to the site's owners that a provider changed, each owed from
 * the start that recorded the change until core has answered it.
 *
 * A notice is a row of the AI settings beside the providers the starts saw,
 * kept in the transaction that claims its change (`seenSetStore`), so it
 * outlives the process that owes it. Its key names the change's
 * generation and how often it was tried, `provider-notice:000000000002:01`:
 * taking a try moves the row to the next key in one update, so of several
 * starts at once exactly one takes it. Two answers keep it for a later start:
 * "unavailable", as where a process ends while sending, each wait twice the
 * one before; and "refused", by the daily limit, until that has room. Any
 * other settles it. {@link MOST_TRIES} tries in all.
 *
 * One email a change: only one start takes a try, and core sends nothing for
 * a change it already emailed about (the send's dedupe key).
 *
 * @module settings/owed-notices
 */

/** How often a notice is tried before it is given up: about eight hours of waits in all, where no limit refused it. */
export const MOST_TRIES = 10;

/** The wait after the first try; each later one is twice the wait before it. */
const FIRST_WAIT_MS = 60_000;

/** A notice the owners are still owed. */
export interface OwedNotice {
  /** The generation of the change it is about. */
  readonly generation: number;
  /** How often a start has taken it to send. */
  readonly tries: number;
  /** When a start may next take it: milliseconds since 1970. */
  readonly dueAt: number;
  readonly change: ProviderChange;
  /** The set the change led to, whose address hashes name the change. */
  readonly now: SeenSet;
}

/** Where owed notices are kept, reached through the plugin's database. */
export interface OwedNoticeStore {
  /** Every notice still owed, oldest change first. */
  all(): Promise<OwedNotice[]>;
  /**
   * Takes one more try of `notice`, due again at `dueAt`: the notice as taken,
   * or null where another start took it.
   */
  take(notice: OwedNotice, dueAt: number): Promise<OwedNotice | null>;
  /** Has `notice`, as it stands, due at `dueAt` instead. */
  postpone(notice: OwedNotice, dueAt: number): Promise<void>;
  /** Removes `notice` as it stands: true for the one start that removed it. */
  settle(notice: OwedNotice): Promise<boolean>;
}

/** The settings key a notice is kept under: fixed widths, so they sort in order. */
export function noticeKey(generation: number, tries: number): string {
  return `provider-notice:${String(generation).padStart(12, "0")}:${String(tries).padStart(2, "0")}`;
}

/** The generation and tries a key names, or null for any other key. */
export function noticeOfKey(
  key: string
): Pick<OwedNotice, "generation" | "tries"> | null {
  const match = /^provider-notice:(\d{12}):(\d{2})$/.exec(key);
  return match === null
    ? null
    : { generation: Number(match[1]), tries: Number(match[2]) };
}

/** The wait after try `tries`: a minute after the first, then twice the one before. */
function waitAfter(tries: number): number {
  return FIRST_WAIT_MS * 2 ** (tries - 1);
}

/** What a start does with the notices it takes. */
export interface OwedNoticeDeps {
  /** Asks core to email the owners about the notice's change. */
  send(notice: OwedNotice): Promise<SuperAdminEmailResult>;
  /** Says that a notice was given up: the owners were not told. */
  gaveUp(notice: OwedNotice): void;
  /** The time now, in milliseconds since 1970. */
  clock(): number;
}

/** Removes `notice` for good, untold, and has the one start that did say so. */
async function giveUp(
  store: OwedNoticeStore,
  notice: OwedNotice,
  deps: OwedNoticeDeps
): Promise<void> {
  if (await store.settle(notice)) deps.gaveUp(notice);
}

/** Sends one due notice, if no other start takes it first, and settles it by core's answer. */
async function sendOne(
  store: OwedNoticeStore,
  notice: OwedNotice,
  deps: OwedNoticeDeps
): Promise<void> {
  // Its last try never finished: the process ended before core answered.
  if (notice.tries >= MOST_TRIES) return giveUp(store, notice, deps);
  // Due again as it is taken, so one whose process ends now is tried again.
  const taken = await store.take(
    notice,
    deps.clock() + waitAfter(notice.tries + 1)
  );
  if (taken === null) return;
  // Core's send never throws; a throw on the way to it says as little.
  const result = await deps
    .send(taken)
    .catch(() => ({ status: "unavailable" }) as const);
  if (result.status !== "unavailable" && result.status !== "refused") {
    await store.settle(taken);
    return;
  }
  if (taken.tries >= MOST_TRIES) return giveUp(store, taken, deps);
  // The daily limit's own word on when it has room. A send that never
  // finished counts against it too, so this can be the notice's own.
  if (result.status === "refused") {
    await store.postpone(taken, deps.clock() + result.retryAfterMs);
  }
}

/**
 * Sends the notices a start finds owed and due, the one it just recorded
 * among them, in the order their changes were made.
 */
export async function sendOwedNotices(
  store: OwedNoticeStore,
  deps: OwedNoticeDeps
): Promise<void> {
  for (const notice of await store.all()) {
    if (deps.clock() < notice.dueAt) continue;
    await sendOne(store, notice, deps);
  }
}
