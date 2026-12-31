/**
 * The site's random ID, made by its first start and kept in its own database.
 *
 * It takes nothing a site could be recognised by (no address, owner, content,
 * database address or machine), so nothing can be derived from them: the
 * signature has no room for any of it. A copied database keeps the ID, as a
 * dump and restore copies the row; a site whose database has none makes one.
 *
 * @module domains/usage-data/site-id
 * @experimental
 */

import type { MetaService } from "../meta/services/meta-service";

import { USAGE_META_KEYS } from "./keys";

/** Makes a new random ID. */
type MakeId = () => string | Promise<string>;

/**
 * The usage-data package's random ID, the one the install ID is made with:
 * 128 random bits as 32 lowercase hex characters. Loaded only when an ID is
 * to be made, so a start that already has one never loads the package.
 */
const randomId: MakeId = async () =>
  (await import("@nextlyhq/telemetry")).newRandomId();

/**
 * The site's ID: the stored one, or a new random one stored now.
 *
 * Read first, so every start after the first writes nothing. The write is a
 * conditional insert and the answer is read back from the database, so two
 * instances making the first start together both answer the one that landed
 * first rather than each its own. A stored value is never rewritten, whatever
 * it holds: a copy keeps the ID it came with. `null` when the stored value is
 * not text.
 *
 * @experimental
 */
export async function ensureSiteId(
  meta: Pick<MetaService, "getEntry" | "insertIfAbsent">,
  makeId: MakeId = randomId
): Promise<string | null> {
  const stored = await meta.getEntry<unknown>(USAGE_META_KEYS.siteId);
  if (stored.present) return asText(stored.value);
  await meta.insertIfAbsent(USAGE_META_KEYS.siteId, await makeId());
  const landed = await meta.getEntry<unknown>(USAGE_META_KEYS.siteId);
  return landed.present ? asText(landed.value) : null;
}

function asText(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}
