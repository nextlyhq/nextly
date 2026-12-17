/**
 * The install ID the installer wrote into the project's environment file
 * (`NEXTLY_INSTALL_ID`), kept in the site's database by the first start that
 * finds it, so the site can name the install it came from.
 *
 * @module domains/usage-data/install-id
 * @experimental
 */

import type { MetaService } from "../meta/services/meta-service";

import { USAGE_META_KEYS } from "./keys";

/** What the installer makes: 128 random bits as 32 lowercase hex characters. */
const INSTALL_ID = /^[0-9a-f]{32}$/;

/**
 * Keep the install ID `env` names, once.
 *
 * The first value kept stays: a later start naming another leaves it, and the
 * write is a conditional insert, so two instances starting together keep one.
 * Anything but what the installer makes is ignored rather than stored, since
 * nothing could use it. With no install ID named, the database is not asked.
 *
 * @experimental
 */
export async function keepInstallId(
  meta: Pick<MetaService, "getEntry" | "insertIfAbsent">,
  env: Readonly<Record<string, string | undefined>>
): Promise<void> {
  const named = env.NEXTLY_INSTALL_ID?.trim();
  if (named === undefined || !INSTALL_ID.test(named)) return;
  const kept = await meta.getEntry(USAGE_META_KEYS.installId);
  if (kept.present) return;
  await meta.insertIfAbsent(USAGE_META_KEYS.installId, named);
}
