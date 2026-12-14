/**
 * Where the next page of the Activity log starts, sealed.
 *
 * A page the read stopped early (its work bound reached before the page
 * filled) continues after the last row it READ, which may be a row its
 * reader may not see. A position anyone could decode would then say that
 * something the reader may not see happened at that instant. So the position
 * is encrypted and authenticated (AES-256-GCM), and only this install can
 * open it.
 *
 * It is also bound to the reader and to the filters it was made under: a
 * cursor handed to someone else, or replayed under other filters, is refused
 * rather than read as a position in a list it was never part of.
 *
 * The key is derived (HKDF) from the install's secret for this use alone.
 * Every generation of the secret the install still reads with opens a cursor,
 * the current one first, so rotating `NEXTLY_SECRET` with the old one in
 * `NEXTLY_SECRET_PREVIOUS` keeps an open page working; a cursor sealed under a
 * generation no longer listed is refused like any other that does not open.
 *
 * Refusal is a validation error, never a failure: the reader starts again
 * from the top.
 *
 * @module domains/audit/activity-log-cursor
 * @experimental
 */
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  hkdfSync,
  randomBytes,
} from "node:crypto";

import { z } from "zod";

import { NextlyError } from "../../errors/nextly-error";
import { env } from "../../shared/lib/env";
import {
  generationsCurrentFirst,
  type SecretGeneration,
} from "../../shared/lib/secret-generations";

/** Which of the two records a row is on, in the order ties are broken. */
export type ActivityRecord = "security" | "activity";

/** A row's place in the log's order: newest first, then record, then id. */
export interface ActivityLogPosition {
  /** The row's `created_at`, in milliseconds. */
  at: number;
  record: ActivityRecord;
  id: string;
}

/** What a cursor is bound to. */
export interface CursorBinding {
  /** Who it was made for: their user id and how they signed in. */
  viewer: string;
  /** The filters it was made under (`filtersDigestInput`). */
  filters: string;
}

/** What this use of the install's secret is called. */
const CURSOR_KEY_INFO = "nextly activity log cursor";
const VERSION = "c1";
const IV_BYTES = 12;
const TAG_BYTES = 16;

/** Derived once per generation and kept: an HKDF per page is wasted work. */
const keys = new Map<SecretGeneration, Buffer>();

function keyFor(secret: SecretGeneration): Buffer {
  const known = keys.get(secret);
  if (known) return known;
  const key = Buffer.from(
    hkdfSync("sha256", secret ?? "", "", CURSOR_KEY_INFO, 32)
  );
  keys.set(secret, key);
  return key;
}

function generations(): SecretGeneration[] {
  return generationsCurrentFirst(env.NEXTLY_SECRET, env.NEXTLY_SECRET_PREVIOUS);
}

/** The binding as it is sealed: short digests, so the cursor stays short. */
function bound(binding: CursorBinding): string {
  return createHash("sha256")
    .update(`${binding.viewer}\n${binding.filters}`)
    .digest("base64url")
    .slice(0, 22);
}

const SEALED = z.object({
  at: z.number().int().nonnegative(),
  record: z.enum(["security", "activity"]),
  id: z.string().min(1).max(255),
  bound: z.string(),
});

/** `position`, sealed for `binding` under the install's current secret. */
export function sealActivityCursor(
  position: ActivityLogPosition,
  binding: CursorBinding
): string {
  const [current] = generations();
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", keyFor(current), iv);
  const plain = JSON.stringify({ ...position, bound: bound(binding) });
  const sealed = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return `${VERSION}.${Buffer.concat([iv, cipher.getAuthTag(), sealed]).toString("base64url")}`;
}

/** The plain text `body` opens to under `secret`, or undefined. */
function openWith(body: Buffer, secret: SecretGeneration): string | undefined {
  try {
    const decipher = createDecipheriv(
      "aes-256-gcm",
      keyFor(secret),
      body.subarray(0, IV_BYTES)
    );
    decipher.setAuthTag(body.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
    return Buffer.concat([
      decipher.update(body.subarray(IV_BYTES + TAG_BYTES)),
      decipher.final(),
    ]).toString("utf8");
  } catch {
    return undefined;
  }
}

function expired(): NextlyError {
  return NextlyError.validation({
    errors: [
      {
        path: "before",
        code: "CURSOR_EXPIRED",
        message:
          "This page of the activity log can no longer be continued; start again from the top.",
      },
    ],
  });
}

/**
 * The position `cursor` holds, when it opens under a generation of the
 * install's secret and was made for `binding`. Refuses, with a validation
 * error, one that was changed, was made for another reader or other filters,
 * or no generation the install still reads with opens.
 */
export function openActivityCursor(
  cursor: string,
  binding: CursorBinding
): ActivityLogPosition {
  const [version, encoded] = cursor.split(".");
  if (version !== VERSION || !encoded) throw expired();
  const body = Buffer.from(encoded, "base64url");
  if (body.length <= IV_BYTES + TAG_BYTES) throw expired();
  for (const secret of generations()) {
    const plain = openWith(body, secret);
    if (plain === undefined) continue;
    let value: unknown;
    try {
      value = JSON.parse(plain);
    } catch {
      throw expired();
    }
    const parsed = SEALED.safeParse(value);
    if (!parsed.success || parsed.data.bound !== bound(binding)) {
      throw expired();
    }
    const { at, record, id } = parsed.data;
    return { at, record, id };
  }
  throw expired();
}
