/**
 * Seal the webhook addresses stored before addresses were sealed, once, as
 * `nextly migrate`'s core step adds the prefix column.
 *
 * Each address still readable is sealed with the site's main secret and given
 * its prefix (`address.ts`); a sealed one without a prefix, which only a run
 * stopped between its two writes could leave, gets its prefix. Idempotent:
 * only those rows are touched, so a second run changes nothing. Each write is
 * conditional on the address it read, so an address the running site replaced
 * meanwhile is left as that write made it.
 *
 * @module domains/webhooks/seal-stored-urls
 */
import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";
import { and, eq, isNull, like, or } from "drizzle-orm";

import { NextlyError } from "../../errors";
import { webhookTables } from "../../schemas/webhooks";

import {
  isSealedWebhookUrl,
  openWebhookUrl,
  sealWebhookUrl,
  webhookUrlPrefix,
} from "./address";

/** The slice of a Drizzle handle the fill uses. */
interface FillCapable {
  select(fields: unknown): {
    from(table: unknown): {
      where(
        condition: unknown
      ): Promise<Array<{ id: string; url: string; urlPrefix: string | null }>>;
    };
  };
  update(table: unknown): {
    set(data: unknown): { where(condition: unknown): Promise<unknown> };
  };
}

/**
 * Seal every stored address still readable, and fill every missing prefix.
 *
 * @param key the site's main secret; without one, a readable address is a
 *   refusal rather than something left readable
 * @returns how many rows were written
 */
export async function sealStoredWebhookUrls(
  db: unknown,
  dialect: SupportedDialect,
  key: string | undefined
): Promise<number> {
  const { nextlyWebhooks: t } = webhookTables(dialect);
  const handle = db as FillCapable;
  // An address always holds `://` and a sealed one never does, so this finds
  // exactly the readable ones, on every dialect, deleted endpoints included.
  const rows = await handle
    .select({ id: t.id, url: t.url, urlPrefix: t.urlPrefix })
    .from(t)
    .where(or(like(t.url, "%://%"), isNull(t.urlPrefix)));
  if (rows.length === 0) return 0;
  if (!key) throw mainSecretNeeded(rows.length);

  for (const row of rows) {
    const sealed = isSealedWebhookUrl(row.url);
    const url = sealed ? openWebhookUrl(row.url, key) : row.url;
    await handle
      .update(t)
      .set({
        url: sealed ? row.url : sealWebhookUrl(url, key),
        urlPrefix: webhookUrlPrefix(url),
      })
      .where(and(eq(t.id, row.id), eq(t.url, row.url)));
  }
  return rows.length;
}

/**
 * The refusal when the main secret is missing where `nextly migrate` runs.
 * Said to the operator in full: the command is theirs, and the remedy is one
 * setting.
 */
function mainSecretNeeded(count: number): NextlyError {
  return new NextlyError({
    code: "CONFIGURATION_ERROR",
    publicMessage:
      `${count} webhook address${count === 1 ? " is" : "es are"} stored readable, and \`nextly migrate\` seals ` +
      "them with NEXTLY_SECRET, which is not set where it runs. Set NEXTLY_SECRET to the value the site runs " +
      "with, then run `nextly migrate` again.",
  });
}
