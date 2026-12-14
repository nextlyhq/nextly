/**
 * Held bulk and scheduled sends: where a send that a feature declares as
 * going to many people, or as scheduled for later (a newsletter, a
 * campaign), waits while the site is not production or is held, until a
 * person releases or discards it on Settings › Environments.
 *
 * One `nextly_meta` row per held send, under a prefix of its own
 * (`held-send.`), keyed by a digest of who declared it, its kind and the
 * declarer's own reference for it, so declaring the same send twice holds it
 * once. `nextly_meta` is the site's own working state (`data/secrets/
 * core-labels`), and the prefix is one of the site's own keys
 * (`meta/site-own-keys`): an export or a copy between sites carries none of
 * them, so a copy never brings another site's held sends.
 *
 * Only what the list shows is kept: a title, how many people it goes to and
 * when it was due. The send itself (its message, its recipients) stays with
 * the feature that declared it, which sends it when it is released.
 *
 * A send being released is claimed, not removed: its row stays, marked with
 * when the release began, so declaring it again meanwhile holds nothing new
 * and a second release finds nothing to take. The row goes once the release
 * has sent it, and returns to held where the release failed. A claim older
 * than a release can take (a process that stopped mid-release) lapses, and
 * the send is held again.
 *
 * @module domains/environments/bulk-sends/store
 * @experimental
 */

import { createHash } from "node:crypto";

import { z } from "zod";

import type { MetaService } from "../../meta/services/meta-service";

/** The prefix of every held send's key. */
export const HELD_SEND_PREFIX = "held-send.";

/** The longest kind, reference and title a declaration may give. */
export const HELD_SEND_LIMITS = Object.freeze({
  kind: 64,
  ref: 200,
  title: 200,
});

/** A held send's row as stored. `v` is raised with any change a reader must know of. */
const storedHeldSendSchema = z.object({
  v: z.literal(1),
  owner: z.string().min(1),
  kind: z.string().min(1).max(HELD_SEND_LIMITS.kind),
  ref: z.string().min(1).max(HELD_SEND_LIMITS.ref),
  title: z.string().min(1).max(HELD_SEND_LIMITS.title),
  recipients: z.number().int().nonnegative(),
  dueAt: z.string().min(1).nullable(),
  heldAt: z.string().min(1),
  /** When a release that has not finished began, as an ISO 8601 time. */
  releasing: z.string().min(1).nullable().optional(),
});

/** A held send's row as stored. */
export type StoredHeldSend = z.infer<typeof storedHeldSendSchema>;

/** A held send, as the list and the release read it. @experimental */
export interface HeldSend {
  /** Its id: the digest its key carries. */
  id: string;
  /** Who declared it: a plugin's name, or `nextly` for core. */
  owner: string;
  /** What kind of send it is, as its declarer names it (`newsletter`). */
  kind: string;
  /** The declarer's own reference for it. */
  ref: string;
  /** What the list calls it ("December newsletter"). */
  title: string;
  /** How many people it goes to. */
  recipients: number;
  /** When it was due to go, for a scheduled send; null for one sent at once. */
  dueAt: Date | null;
  /** When it was held. */
  heldAt: Date;
}

/** What a held send's store reads and writes through. */
export type HeldSendMeta = Pick<
  MetaService,
  | "getEntry"
  | "insertIfAbsent"
  | "deleteIfEquals"
  | "compareAndSet"
  | "entriesWithPrefix"
>;

/**
 * What declaring a send reads and writes: the row's presence, and the row
 * made where none is. Narrower than {@link HeldSendMeta}, so the store a plugin
 * context already holds for its digests serves.
 *
 * @experimental
 */
export type DeclaringMeta = Pick<HeldSendMeta, "getEntry" | "insertIfAbsent">;

/** How long a release's claim holds before it lapses and the send is held again. */
const RELEASE_LEASE_MS = 10 * 60_000;

/** Whether `stored` is claimed by a release still within its lease at `now`. */
function claimedAt(stored: StoredHeldSend, now: Date): boolean {
  if (stored.releasing === undefined || stored.releasing === null) return false;
  const began = new Date(stored.releasing).getTime();
  return Number.isFinite(began) && now.getTime() - began < RELEASE_LEASE_MS;
}

/**
 * The id of the send `owner` declared as `kind` and `ref`: a digest, so the
 * key is short and holds nothing the declarer wrote. The three are digested
 * as one JSON array, never joined by a separator, since any separator could
 * be part of a kind or a reference, and two sends would then share an id.
 */
function heldSendId(owner: string, kind: string, ref: string): string {
  return createHash("sha256")
    .update(JSON.stringify([owner, kind, ref]))
    .digest("hex")
    .slice(0, 32);
}

/** The key of the held send with `id`. */
function keyOf(id: string): string {
  return `${HELD_SEND_PREFIX}${id}`;
}

/** A held send's id as the key holds it: 32 lowercase hex characters. */
const HELD_SEND_ID = /^[0-9a-f]{32}$/;

/** Whether `id` can name a held send: what a route takes from its caller. */
export function isHeldSendId(id: string): boolean {
  return HELD_SEND_ID.test(id);
}

/** A stored value, read, or null where this release can't read it. */
function storedOfValue(value: unknown): StoredHeldSend | null {
  const parsed = storedHeldSendSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** The held send a stored value describes, or null where this release can't read it. */
function heldSendOf(id: string, value: unknown): HeldSend | null {
  const stored = storedOfValue(value);
  return stored === null ? null : sendOfStored(id, stored);
}

/** The held send `stored` describes, under `id`. */
function sendOfStored(id: string, stored: StoredHeldSend): HeldSend {
  return {
    id,
    owner: stored.owner,
    kind: stored.kind,
    ref: stored.ref,
    title: stored.title,
    recipients: stored.recipients,
    dueAt: stored.dueAt === null ? null : new Date(stored.dueAt),
    heldAt: new Date(stored.heldAt),
  };
}

/**
 * Hold `stored`, unless the same send is held already, and answer the send
 * as held: the one already there where it was declared before.
 *
 * @experimental
 */
export async function holdSend(
  meta: DeclaringMeta,
  stored: StoredHeldSend
): Promise<HeldSend> {
  const id = heldSendId(stored.owner, stored.kind, stored.ref);
  await meta.insertIfAbsent(keyOf(id), stored);
  const entry = await meta.getEntry(keyOf(id));
  // Read back, so a send declared twice answers the first holding; a row
  // released or discarded between the two reads is answered as this one.
  const held = entry.present ? heldSendOf(id, entry.value) : null;
  return held ?? sendOfStored(id, stored);
}

/**
 * The id of the send `owner` declared as `kind` and `ref`, where its row is
 * still there, held or being released; null where none is.
 *
 * @experimental
 */
export async function heldSendIdFor(
  meta: DeclaringMeta,
  owner: string,
  kind: string,
  ref: string
): Promise<string | null> {
  const id = heldSendId(owner, kind, ref);
  return (await meta.getEntry(keyOf(id))).present ? id : null;
}

/**
 * Every held send, oldest first, at `now`: one a release has claimed is left
 * out until its claim lapses. A row this release can't read is left out, and
 * left where it is.
 *
 * @experimental
 */
export async function listHeldSends(
  meta: HeldSendMeta,
  now: Date = new Date()
): Promise<HeldSend[]> {
  const entries = await meta.entriesWithPrefix(HELD_SEND_PREFIX);
  return entries
    .flatMap(({ key, value }) => {
      const stored = storedOfValue(value);
      // One being released is not listed: it is on its way out.
      if (stored === null || claimedAt(stored, now)) return [];
      return [sendOfStored(key.slice(HELD_SEND_PREFIX.length), stored)];
    })
    .sort(
      (a, b) =>
        a.heldAt.getTime() - b.heldAt.getTime() || a.id.localeCompare(b.id)
    );
}

/**
 * Take the held send with `id` off the list, on `executor` where given (a
 * transaction's own handle): answered only to the one caller whose delete
 * removed it. Null where no such send is held, another caller took it first,
 * or a release has claimed it.
 *
 * @experimental
 */
export async function takeHeldSend(
  meta: HeldSendMeta,
  id: string,
  executor?: unknown,
  now: Date = new Date()
): Promise<HeldSend | null> {
  const entry = await meta.getEntry(keyOf(id), executor);
  if (!entry.present) return null;
  const stored = storedOfValue(entry.value);
  if (stored === null || claimedAt(stored, now)) return null;
  return (await meta.deleteIfEquals(keyOf(id), entry.value, executor))
    ? sendOfStored(id, stored)
    : null;
}

/** A release's claim on a held send: the send, and its row as the claim left it. */
export interface ReleaseClaim {
  send: HeldSend;
  /**
   * The claimed row, which the claim's end compares against: replaced each
   * time a running release renews it.
   */
  claimed: StoredHeldSend;
}

/**
 * Claim the held send with `id` for a release beginning at `now`: its row is
 * marked, so declaring it again holds nothing new and no other release can
 * claim it. Answered only to the one caller whose mark landed; null where no
 * such send is held, or another release has it.
 *
 * @experimental
 */
export async function claimHeldSend(
  meta: HeldSendMeta,
  id: string,
  now: Date
): Promise<ReleaseClaim | null> {
  const entry = await meta.getEntry(keyOf(id));
  if (!entry.present) return null;
  const stored = storedOfValue(entry.value);
  if (stored === null || claimedAt(stored, now)) return null;
  const claimed: StoredHeldSend = { ...stored, releasing: now.toISOString() };
  return (await meta.compareAndSet(keyOf(id), entry.value, claimed))
    ? { send: sendOfStored(id, stored), claimed }
    : null;
}

/** How often a running release renews its claim: three times a lease. */
const RELEASE_RENEW_MS = RELEASE_LEASE_MS / 3;

/**
 * Keep `claim` standing while its release runs: its lease is renewed from
 * `now` every few minutes, so a send to many people that outlasts one lease
 * is never listed, claimed again or discarded part-way. A renewal that fails
 * is handed to `failed` and leaves the claim as the last one left it; one
 * that finds the row changed leaves it alone.
 *
 * The answer stops the renewals, and resolves once none is in flight, so the
 * claim's end compares against the row as the last renewal wrote it.
 *
 * @experimental
 */
export function keepReleaseClaimed(
  meta: HeldSendMeta,
  claim: ReleaseClaim,
  now: () => Date,
  failed: (error: unknown) => void
): () => Promise<void> {
  const key = keyOf(claim.send.id);
  let renewing: Promise<void> = Promise.resolve();
  const timer = setInterval(() => {
    renewing = renewing.then(async () => {
      const renewed: StoredHeldSend = {
        ...claim.claimed,
        releasing: now().toISOString(),
      };
      try {
        if (await meta.compareAndSet(key, claim.claimed, renewed)) {
          claim.claimed = renewed;
        }
      } catch (error) {
        failed(error);
      }
    });
  }, RELEASE_RENEW_MS);
  // A release still sending never keeps the process alive on its own account.
  timer.unref?.();
  return async () => {
    clearInterval(timer);
    await renewing;
  };
}

/**
 * End a release's claim: `sent`, the row goes; not sent, the send is held
 * again, as it was. Either only where the claim still stands.
 *
 * @experimental
 */
export async function endReleaseClaim(
  meta: HeldSendMeta,
  claim: ReleaseClaim,
  sent: boolean
): Promise<void> {
  const key = keyOf(claim.send.id);
  if (sent) {
    await meta.deleteIfEquals(key, claim.claimed);
    return;
  }
  await meta.compareAndSet(key, claim.claimed, {
    ...claim.claimed,
    releasing: null,
  });
}

/** A held send as its row stores it. */
export function storedOf(send: Omit<HeldSend, "id">): StoredHeldSend {
  return {
    v: 1,
    owner: send.owner,
    kind: send.kind,
    ref: send.ref,
    title: send.title,
    recipients: send.recipients,
    dueAt: send.dueAt === null ? null : send.dueAt.toISOString(),
    heldAt: send.heldAt.toISOString(),
  };
}
