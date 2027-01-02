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
import { createHash } from "node:crypto";

import { z } from "zod";

import { NextlyError } from "../../errors/nextly-error";
import { openText, sealText } from "../../shared/lib/sealed-text";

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

/**
 * What this use of the install's secret is called: the name its key is
 * derived under (`sealed-text`), so a cursor opens for this use alone.
 */
const CURSOR_KEY_INFO = "nextly activity log cursor";
const VERSION = "c1";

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
  const plain = JSON.stringify({ ...position, bound: bound(binding) });
  return `${VERSION}.${sealText(CURSOR_KEY_INFO, plain)}`;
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
  const plain = openText(CURSOR_KEY_INFO, encoded);
  if (plain === undefined) throw expired();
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
