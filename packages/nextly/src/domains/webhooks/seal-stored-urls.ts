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
import {
  and,
  count,
  eq,
  isNull,
  like,
  or,
  sql,
  type AnyColumn,
} from "drizzle-orm";

import { NextlyError } from "../../errors";
import { webhookTables } from "../../schemas/webhooks";
import { affectedRowCount } from "../../shared/lib/affected-row-count";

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

/** The slice of a Drizzle handle the count uses. */
interface CountCapable {
  select(fields: unknown): {
    from(table: unknown): {
      where(condition: unknown): Promise<Array<{ rows: unknown }>>;
    };
  };
}

/**
 * Seal every stored address still readable, and fill every missing prefix.
 *
 * @param key the site's main secret; without one, a readable address is a
 *   refusal rather than something left readable
 * @returns how many rows were written, counted from the writes themselves, so
 *   a row the running site changed meanwhile is not counted
 */
export async function sealStoredWebhookUrls(
  db: unknown,
  dialect: SupportedDialect,
  key: string | undefined
): Promise<number> {
  const { nextlyWebhooks: t } = webhookTables(dialect);
  const handle = db as FillCapable;
  const rows = await handle
    .select({ id: t.id, url: t.url, urlPrefix: t.urlPrefix })
    .from(t)
    .where(notSealedYet(t));
  if (rows.length === 0) return 0;
  if (!key) throw mainSecretNeeded(rows.length);

  let written = 0;
  for (const row of rows) {
    const url = readableUrl(row.url, key);
    // A sealed address this server cannot open keeps its empty prefix: it is
    // named as unreadable until someone replaces it, and the run goes on.
    if (url === null) continue;
    const change = {
      url: isSealedWebhookUrl(row.url) ? row.url : sealWebhookUrl(url, key),
      urlPrefix: webhookUrlPrefix(url),
    };
    try {
      const result = await handle
        .update(t)
        .set(change)
        .where(and(eq(t.id, row.id), sameStoredUrl(t.url, row.url, dialect)));
      written += affectedRowCount(result, dialect);
    } catch (err) {
      throw sealWriteFailed(row.id, err);
    }
  }
  return written;
}

/**
 * The rows the seal is for. An address always holds `://` and a sealed one
 * never does, so this finds exactly the readable ones, on every dialect,
 * deleted endpoints included, and those without a prefix.
 */
function notSealedYet(t: { url: AnyColumn; urlPrefix: AnyColumn }) {
  return or(like(t.url, "%://%"), isNull(t.urlPrefix));
}

/** How many addresses `sealStoredWebhookUrls` would look at, reading none. */
export async function countUnsealedWebhookUrls(
  db: unknown,
  dialect: SupportedDialect
): Promise<number> {
  const { nextlyWebhooks: t } = webhookTables(dialect);
  const [found] = await (db as CountCapable)
    .select({ rows: count() })
    .from(t)
    .where(notSealedYet(t));
  return Number(found?.rows ?? 0);
}

/**
 * The condition a write holds to: the address is still exactly the one read.
 * MySQL compares text under the column's collation, case-insensitive by
 * default, which would let an address changed only in case meanwhile be
 * overwritten with the old one sealed, so there both sides are compared as
 * bytes. PostgreSQL and SQLite compare text exactly already.
 */
function sameStoredUrl(
  column: AnyColumn,
  url: string,
  dialect: SupportedDialect
) {
  return dialect === "mysql"
    ? sql`CAST(${column} AS BINARY) = CAST(${url} AS BINARY)`
    : eq(column, url);
}

/** A stored address opened, or null when it was sealed with another key. */
function readableUrl(stored: string, key: string): string | null {
  try {
    return openWebhookUrl(stored, key);
  } catch {
    return null;
  }
}

/**
 * A sealing write the database refused. Built without the driver's error as
 * its cause, whose message quotes the statement's parameters, the readable
 * address among them: the command prints its error's whole cause chain.
 */
function sealWriteFailed(webhookId: string, err: unknown): NextlyError {
  const code = (err as { code?: unknown } | null)?.code;
  return new NextlyError({
    code: "INTERNAL_ERROR",
    publicMessage:
      `Sealing the address of webhook ${webhookId} failed: the database refused the write, and the ` +
      "address was left as it was. Run `nextly migrate` again.",
    logContext: {
      reason: "webhook-url-seal-write-failed",
      webhookId,
      ...(typeof code === "string" ? { driverCode: code } : {}),
    },
  });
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
