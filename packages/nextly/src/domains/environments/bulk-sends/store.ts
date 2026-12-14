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
  "getEntry" | "insertIfAbsent" | "deleteIfEquals" | "entriesWithPrefix"
>;

/**
 * The id of the send `owner` declared as `kind` and `ref`: a digest, so the
 * key is short and holds nothing the declarer wrote.
 */
function heldSendId(owner: string, kind: string, ref: string): string {
  return createHash("sha256")
    .update(`${owner}\u0000${kind}\u0000${ref}`)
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

/** The held send a stored value describes, or null where this release can't read it. */
function heldSendOf(id: string, value: unknown): HeldSend | null {
  const parsed = storedHeldSendSchema.safeParse(value);
  return parsed.success ? sendOfStored(id, parsed.data) : null;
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
  meta: HeldSendMeta,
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
 * Every held send, oldest first. A row this release can't read is left out,
 * and left where it is.
 *
 * @experimental
 */
export async function listHeldSends(meta: HeldSendMeta): Promise<HeldSend[]> {
  const entries = await meta.entriesWithPrefix(HELD_SEND_PREFIX);
  return entries
    .flatMap(({ key, value }) => {
      const send = heldSendOf(key.slice(HELD_SEND_PREFIX.length), value);
      return send === null ? [] : [send];
    })
    .sort(
      (a, b) =>
        a.heldAt.getTime() - b.heldAt.getTime() || a.id.localeCompare(b.id)
    );
}

/**
 * Take the held send with `id` off the list, on `executor` where given (a
 * transaction's own handle): answered only to the one caller whose delete
 * removed it, so a send two people release at once is sent once. Null where
 * no such send is held, or another caller took it first.
 *
 * @experimental
 */
export async function takeHeldSend(
  meta: HeldSendMeta,
  id: string,
  executor?: unknown
): Promise<HeldSend | null> {
  const entry = await meta.getEntry(keyOf(id), executor);
  if (!entry.present) return null;
  const send = heldSendOf(id, entry.value);
  if (send === null) return null;
  return (await meta.deleteIfEquals(keyOf(id), entry.value, executor))
    ? send
    : null;
}

/**
 * Put `send` back on the list, as it was: a release that could not send it
 * leaves it held rather than lost.
 *
 * @experimental
 */
export async function putBackHeldSend(
  meta: HeldSendMeta,
  send: HeldSend
): Promise<void> {
  await meta.insertIfAbsent(keyOf(send.id), storedOf(send));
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
