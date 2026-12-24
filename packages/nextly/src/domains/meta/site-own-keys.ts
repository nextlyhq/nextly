/**
 * The `nextly_meta` keys that belong to the site itself rather than to its
 * content.
 *
 * A whole-database dump and restore keeps them: that is how a copied database
 * keeps the site ID it was made with. An export, an import or a site-to-site
 * copy of content must skip them, so the receiving site keeps its own: a
 * content copy that carried a site ID, a usage-data switch or an AI access
 * level would overwrite the receiver's with the sender's.
 *
 * Matched by prefix rather than listed key by key, so a key added under a
 * prefix later is covered without anyone remembering to list it.
 *
 * @module domains/meta/site-own-keys
 * @experimental
 */

import { AI_ACCESS_META_PREFIX } from "../command-door/ai-access-level";
import { SYSTEM_ALERTS_META_PREFIX } from "../notices/system-alert-emails";

/**
 * The prefixes of the site's own keys: its usage data; the bulk and scheduled
 * sends it holds (`environments/bulk-sends`), which are this site's to release
 * or discard and never another's; the AI access setting's, so a copy from
 * a site at Full never opens the site it lands on; and the "Email system
 * alerts" setting's, so a staging site that takes production's content keeps
 * its own choice of whether it emails its failures.
 */
const SITE_OWN_META_PREFIXES = [
  "usage.",
  "held-send.",
  AI_ACCESS_META_PREFIX,
  SYSTEM_ALERTS_META_PREFIX,
] as const;

/**
 * Whether `key` is one of the site's own `nextly_meta` keys, which exports,
 * imports and site-to-site copies leave behind.
 *
 * @experimental
 */
export function isSiteOwnMetaKey(key: string): boolean {
  return SITE_OWN_META_PREFIXES.some(prefix => key.startsWith(prefix));
}
