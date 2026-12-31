/**
 * The catch-all address: the one address a staging site sends every email
 * to (the admin calls it the "Test inbox"), and the one place it is read and
 * written.
 *
 * Kept as one `nextly_meta` row, as the site's stamp and the held-copy mark
 * are, under a key this module keeps to itself. `nextly_meta` is the site's
 * own working state (`data/secrets/core-labels`): an export or a copy between
 * sites carries none of it, so a copy into a staging site keeps the address
 * that site set, and a copy out of it never hands its address to another.
 *
 * A stored value this release cannot read counts as no address: staging then
 * writes its email to the log, which reaches nobody.
 *
 * @module domains/environments/catch-all/store
 * @experimental
 */

import { NextlyError } from "../../../errors";
import { mailboxOf } from "../../email/delivery-record";
import { isSendableAddress } from "../../email/services/recipients";
import type { MetaService } from "../../meta/services/meta-service";

/** The row's key in `nextly_meta`. Not exported: nothing else may address it. */
const CATCH_ALL_KEY = "site.catch-all-address";

/** The longest address a mailbox can have (RFC 5321's path limit, less its brackets). */
const MAX_ADDRESS_LENGTH = 254;

/** The value as stored. */
interface StoredCatchAll {
  address: string;
}

/**
 * Whether `value` can be the catch-all address: one mailbox an email can be
 * sent to, with no display name, within a mailbox's length.
 *
 * @experimental
 */
export function isCatchAllAddress(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= MAX_ADDRESS_LENGTH &&
    isSendableAddress(value) &&
    mailboxOf(value) === value
  );
}

/** The address a stored value holds, or null where it holds none this release can read. */
function addressOf(stored: unknown): string | null {
  if (stored === null || typeof stored !== "object") return null;
  const { address } = stored as Partial<StoredCatchAll>;
  return isCatchAllAddress(address) ? address : null;
}

/**
 * The site's catch-all address, or null where none is set.
 *
 * @experimental
 */
export async function readCatchAllAddress(
  meta: Pick<MetaService, "get">
): Promise<string | null> {
  return addressOf(await meta.get<unknown>(CATCH_ALL_KEY));
}

/**
 * Set the site's catch-all address, or remove it with null or an empty
 * value, on `executor` where given (a transaction's own handle, so the
 * change commits with whatever else the transaction records). Surrounding
 * whitespace is dropped. A removal keeps the row, holding nothing, which
 * reads as no address: the row is what a change locks to take its turn, so
 * it never goes once made.
 *
 * @returns The address now set, or null for none
 * @throws NextlyError (validation) when the value is not one mailbox
 * @experimental
 */
export async function setCatchAllAddress(
  meta: Pick<MetaService, "upsert">,
  value: string | null,
  executor?: unknown
): Promise<string | null> {
  const address = value?.trim() ?? "";
  if (address === "") {
    await meta.upsert(CATCH_ALL_KEY, null, executor);
    return null;
  }
  if (!isCatchAllAddress(address)) {
    throw NextlyError.validation({
      errors: [
        {
          path: "address",
          code: "INVALID",
          message: "Enter one email address, such as qa@example.com.",
        },
      ],
    });
  }
  const stored: StoredCatchAll = { address };
  await meta.upsert(CATCH_ALL_KEY, stored, executor);
  return address;
}
