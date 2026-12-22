import { createHash } from "node:crypto";

import {
  NextlyError,
  type PluginAuditApi,
  type PluginContext,
  type Secret,
} from "@nextlyhq/plugin-sdk";
import { and, eq } from "@nextlyhq/plugin-sdk/db";
import { z } from "zod";

import type { ResolvedOptions, ResolvedProvider } from "../options";
import { keys } from "../schema/tables";

import { KEY_AUDIT_KINDS } from "./audit";
import { keyPath, type SealedValues } from "./sealing";
import {
  environmentKey,
  keyUnreadable,
  serverKey,
  type Environment,
} from "./sources";

/**
 * Where the key a provider's requests carry comes from:
 *
 * - `environment`: the server's, which wins over a saved key;
 * - `stored`: saved in the AI settings, sealed under the site's secret;
 * - `stored-unreadable`: saved, but it no longer opens (the site's secret
 *   changed), so it has to be entered again;
 * - `none`: neither.
 */
export type KeySourceKind =
  | "environment"
  | "stored"
  | "stored-unreadable"
  | "none";

/**
 * A provider's key as the AI settings show it: where it comes from and its
 * last four characters, never the key. Everything a route, page or command
 * may show about a key is here.
 */
export interface ProviderKeyView {
  readonly provider: string;
  readonly source: KeySourceKind;
  /** The variable the server's key is read from, or null for a kind with none. */
  readonly variable: string | null;
  /** The last four characters of the key in use; null when none is, or it is Bedrock's own. */
  readonly lastFour: string | null;
  /**
   * The key saved here, whether or not it is in use: its last four
   * characters, who saved it and when, and whether it still opens.
   */
  readonly saved: {
    readonly lastFour: string;
    readonly setBy: string | null;
    readonly setAt: string;
    /**
     * Which save this is: a digest of the sealed row, which a fresh random
     * nonce makes new at every save. It tells one save from the next, so a
     * change planned against one goes out of date when the key is replaced,
     * and says nothing of the key: it is no digest of the key itself.
     */
    readonly revision: string;
    /** Null while the config turns saved keys off: the key isn't opened. */
    readonly readable: boolean | null;
  } | null;
  /** Both the server and the AI settings have a key: the server's is used. */
  readonly serverKeyWins: boolean;
  /** The saved key no longer opens, so the owner is asked for it again. */
  readonly askAgain: boolean;
  /** Whether a key may be saved here; false when the config sets `storedKeys: false`. */
  readonly savingAllowed: boolean;
}

/** Who changed a key, and through which door, for the activity log. */
export interface KeyChange {
  readonly provider: string;
  readonly actorUserId: string | null;
  /**
   * `settings` for the admin, `api` for an API key. `cli` is for a command
   * that saves through this service, which the package doesn't have yet.
   */
  readonly via: "settings" | "api" | "cli";
  /** The request it came with, when it came over HTTP. */
  readonly request?: Request;
}

/** What the store reaches: the plugin's database, sealing, audit and log. */
export interface KeyStoreDeps {
  readonly db: PluginContext["db"];
  readonly sealed: () => SealedValues;
  readonly audit: () => PluginAuditApi | undefined;
  readonly logger: PluginContext["logger"];
  /** The environment keys are read from; the process's own by default. */
  readonly environment?: Environment;
  readonly now?: () => Date;
}

/** Provider keys: read for a run, saved and removed by an owner. */
export interface KeyStore {
  /**
   * The key a provider's request carries: the server's when it has one,
   * else the one saved here, wrapped so it redacts if logged. Undefined for
   * a provider that runs with no key (Bedrock's own credentials, a local
   * service). Refuses when a required key is nowhere, or the saved one no
   * longer opens.
   */
  apiKey(provider: ResolvedProvider): Promise<Secret<string> | undefined>;
  /** Every configured provider's key, as the AI settings show it. */
  views(): Promise<ProviderKeyView[]>;
  /**
   * Keys saved for providers the config no longer lists: never used, shown
   * so they can be removed. Never the key, only about it.
   */
  unused(): Promise<{ provider: string; lastFour: string; setAt: string }[]>;
  /** Saves a key for a provider, sealed. Answers the provider's view. */
  save(change: KeyChange & { readonly key: string }): Promise<ProviderKeyView>;
  /**
   * Removes the key saved for a provider, or for one the config no longer
   * lists. Answers the provider's view.
   */
  remove(change: KeyChange): Promise<ProviderKeyView>;
}

/**
 * What a key may be: printable characters with no spaces, as every provider's
 * keys are, of a length a real key has. Checked before anything is sealed,
 * so a pasted line break or a stray space never becomes a saved key.
 */
const KEY = z
  .string()
  .min(8, "a key is at least 8 characters")
  .max(8192, "a key is at most 8192 characters")
  .regex(/^[\x21-\x7e]+$/, "a key has no spaces or line breaks");

/** A provider id's shape, as the options allow it. */
const PROVIDER_ID = /^[a-z][a-z0-9-]{0,39}$/;

/** A stored row, as the store reads it. */
interface StoredKey {
  readonly provider: string;
  readonly sealedKey: string;
  readonly lastFour: string;
  readonly setBy: string | null;
  readonly setAt: Date;
}

/** The last four characters of a key, all a screen ever shows of it. */
function lastFourOf(key: string): string {
  return key.slice(-4);
}

function refused(
  reason: string,
  publicMessage: string,
  context: Record<string, unknown>
): NextlyError {
  return NextlyError.invalidInput({
    message: publicMessage,
    logContext: { reason, ...context },
  });
}

/**
 * `key` sealed for its provider's row. Core refuses to seal without the
 * site's secret, naming it only in its log; the owner saving a key is told
 * which setting is missing, since a setting's name is no secret.
 */
function sealedFor(
  sealed: SealedValues,
  key: string,
  provider: ResolvedProvider
): string {
  try {
    return sealed.seal(key, keyPath(provider));
  } catch (error) {
    if (
      NextlyError.is(error) &&
      error.logContext?.["reason"] === "sealed-value-no-secret"
    ) {
      throw new NextlyError({
        code: "CONFIGURATION_ERROR",
        publicMessage:
          "Keys can't be saved here until the site has a secret: set NEXTLY_SECRET (at least 32 characters) where the site runs, or keep the key on the server.",
        logContext: { reason: "ai-key-no-secret", provider: provider.id },
        cause: error,
      });
    }
    throw error;
  }
}

/** Where the key in use comes from: the server's first, then a saved one. */
function sourceOf(
  serverPresent: boolean,
  saved: StoredKey | undefined,
  readable: boolean
): KeySourceKind {
  if (serverPresent) return "environment";
  if (saved === undefined) return "none";
  return readable ? "stored" : "stored-unreadable";
}

/** The last four characters of the key in use, or null when none is shown. */
function lastFourInUse(
  source: KeySourceKind,
  serverKey: string | undefined,
  saved: StoredKey | undefined
): string | null {
  if (source === "environment") {
    return serverKey === undefined ? null : lastFourOf(serverKey);
  }
  return source === "stored" && saved !== undefined ? saved.lastFour : null;
}

/** A saved key as the settings show it: never the key, only about it. */
function savedView(
  row: StoredKey,
  readable: boolean | null
): NonNullable<ProviderKeyView["saved"]> {
  return {
    lastFour: row.lastFour,
    setBy: row.setBy,
    setAt: row.setAt.toISOString(),
    revision: createHash("sha256")
      .update(row.sealedKey)
      .digest("hex")
      .slice(0, 16),
    readable,
  };
}

/**
 * The keys store over the package's `ai__keys` table. The server's
 * environment is read first for every provider; a saved key is opened only
 * when the environment has none, and only while the config allows saved
 * keys.
 */
export function createKeyStore(
  options: ResolvedOptions,
  deps: KeyStoreDeps
): KeyStore {
  const environment = deps.environment ?? process.env;
  const now = deps.now ?? (() => new Date());
  const byId = new Map(
    options.providers.map(provider => [provider.id, provider])
  );
  const table = deps.db.table(keys);

  const providerOf = (id: string): ResolvedProvider => {
    const provider = byId.get(id);
    if (provider === undefined) {
      throw NextlyError.notFound({
        logContext: { reason: "ai-key-provider-unknown", provider: id },
      });
    }
    return provider;
  };

  const storedRow = async (id: string): Promise<StoredKey | null> =>
    deps.db.select(keys).where(eq(table.provider, id)).first();

  const allStored = async (): Promise<Map<string, StoredKey>> => {
    const rows = await deps.db.select(keys).all();
    return new Map(rows.map(row => [row.provider, row]));
  };

  /** Opens a saved key for its provider; reads only, writes nothing. */
  const opened = (provider: ResolvedProvider, row: StoredKey) =>
    deps.sealed().open(row.sealedKey, keyPath(provider));

  /**
   * Seals a key opened under the site's previous secret again under the
   * current one, so the previous secret can be retired. Only a run does
   * this, never a read of the settings. Best effort: the key opened either
   * way, and a failed rewrite is tried again at the next run.
   *
   * The row is rewritten only while it still holds the envelope the run
   * opened: a key an owner saved in between is newer, and the run's old key
   * must not replace it (nor leave the row's last four describing another
   * key). A rewrite that finds the row changed does nothing.
   */
  const resealed = async (
    provider: ResolvedProvider,
    value: Secret<string>,
    openedEnvelope: string
  ): Promise<void> => {
    // `and` of two conditions is always one; typed as possibly none, so a
    // missing one rewrites nothing rather than every row.
    const sameRow = and(
      eq(table.provider, provider.id),
      eq(table.sealedKey, openedEnvelope)
    );
    if (sameRow === undefined) return;
    try {
      await deps.db
        .update(keys, {
          sealedKey: deps.sealed().seal(value.reveal(), keyPath(provider)),
        })
        .where(sameRow);
    } catch (error) {
      deps.logger.warn(
        `@nextlyhq/plugin-ai: the key saved for "${provider.id}" opened under the previous secret but couldn't be sealed again under the current one (${error instanceof Error ? error.name : typeof error}); it is tried again at its next use.`
      );
    }
  };

  /**
   * Whether a saved key opens, for the settings to show. While the config
   * turns saved keys off a saved key isn't used, so it isn't opened either:
   * null.
   */
  const readableOf = (
    provider: ResolvedProvider,
    row: StoredKey | undefined
  ): boolean | null => {
    if (row === undefined) return false;
    return options.storedKeys ? opened(provider, row).readable : null;
  };

  const viewOf = (
    provider: ResolvedProvider,
    row: StoredKey | undefined
  ): ProviderKeyView => {
    const server = environmentKey(provider, environment);
    const readable = readableOf(provider, row);
    // A saved key counts only while the config allows saved keys.
    const saved = options.storedKeys ? row : undefined;
    const source = sourceOf(server.present, saved, readable === true);
    return {
      provider: provider.id,
      source,
      variable: server.variable,
      lastFour: lastFourInUse(source, server.key, saved),
      saved: row === undefined ? null : savedView(row, readable),
      serverKeyWins: server.present && row !== undefined,
      askAgain: source === "stored-unreadable",
      savingAllowed: options.storedKeys,
    };
  };

  const viewFor = async (
    provider: ResolvedProvider
  ): Promise<ProviderKeyView> =>
    viewOf(provider, (await storedRow(provider.id)) ?? undefined);

  const record = async (kind: string, change: KeyChange): Promise<void> => {
    // Never the key, nor any part of it: which provider, and the door.
    await deps.audit()?.write({
      kind,
      actorUserId: change.actorUserId,
      ...(change.request === undefined ? {} : { request: change.request }),
      metadata: { provider: change.provider, via: change.via },
    });
  };

  /**
   * Writes a provider's sealed key: the row is replaced when there is one,
   * else added. Two first saves at once both find no row; the one whose
   * insert loses to the unique index replaces the row the other added, so
   * each change is one write and one activity row. A database error can
   * quote the values it was given (the sealed key among them), so it never
   * leaves here: the failure is reported with the provider alone.
   */
  const written = async (
    providerId: string,
    values: Omit<StoredKey, "provider">
  ): Promise<"added" | "replaced"> => {
    const replace = () =>
      deps.db.update(keys, values).where(eq(table.provider, providerId));
    try {
      if ((await replace()) > 0) return "replaced";
      try {
        await deps.db.insert(keys, { provider: providerId, ...values });
        return "added";
      } catch (insertFailed) {
        if ((await replace()) > 0) return "replaced";
        throw insertFailed;
      }
    } catch {
      throw NextlyError.internal({
        logContext: { reason: "ai-key-write-failed", provider: providerId },
      });
    }
  };

  return {
    apiKey: async provider => {
      // The server's key first: a saved one is opened only when the
      // environment has none, and only while the config allows saved keys.
      const server = environmentKey(provider, environment);
      if (!server.present && options.storedKeys) {
        const row = await storedRow(provider.id);
        if (row !== null) {
          const result = opened(provider, row);
          if (!result.readable) throw keyUnreadable(provider, result.reason);
          if (result.stale) {
            await resealed(provider, result.value, row.sealedKey);
          }
          return result.value;
        }
      }
      return serverKey(provider, server);
    },

    views: async () => {
      const stored = await allStored();
      return options.providers.map(provider =>
        viewOf(provider, stored.get(provider.id))
      );
    },

    unused: async () => {
      const stored = await allStored();
      return [...stored.values()]
        .filter(row => !byId.has(row.provider))
        .map(row => ({
          provider: row.provider,
          lastFour: row.lastFour,
          setAt: row.setAt.toISOString(),
        }));
    },

    save: async change => {
      // Preconditions first, in order, before anything is sealed or written:
      // the provider is configured, the config allows saved keys, and the
      // key has a key's shape.
      const provider = providerOf(change.provider);
      if (!options.storedKeys) {
        throw new NextlyError({
          code: "BUSINESS_RULE_VIOLATION",
          publicMessage:
            "Saving keys here is turned off in the site's configuration (storedKeys: false). Set the key on the server instead.",
          logContext: {
            reason: "ai-stored-keys-off",
            provider: provider.id,
            via: change.via,
          },
        });
      }
      const parsed = KEY.safeParse(change.key);
      if (!parsed.success) {
        // The issue's own message only: never the value, which is the key.
        throw refused(
          "ai-key-invalid",
          `That doesn't look like a key: ${parsed.error.issues[0]?.message ?? "it isn't one"}.`,
          { provider: provider.id }
        );
      }
      // Sealed before anything is written: refused, naming NEXTLY_SECRET,
      // when the site has no secret.
      const sealedKey = sealedFor(deps.sealed(), parsed.data, provider);
      const outcome = await written(provider.id, {
        sealedKey,
        lastFour: lastFourOf(parsed.data),
        setBy: change.actorUserId,
        setAt: now(),
      });
      await record(
        outcome === "added" ? KEY_AUDIT_KINDS.added : KEY_AUDIT_KINDS.replaced,
        change
      );
      return viewFor(provider);
    },

    remove: async change => {
      // A configured provider's key, or one left behind by a provider the
      // config no longer lists, named by an id of the shape ids have.
      const provider = byId.get(change.provider);
      if (provider === undefined && !PROVIDER_ID.test(change.provider)) {
        throw NextlyError.notFound({
          logContext: { reason: "ai-key-provider-unknown" },
        });
      }
      const removed = await deps.db
        .delete(keys)
        .where(eq(table.provider, change.provider));
      // Removing a key that isn't there changes nothing, so it records
      // nothing either: a repeated request adds no second row.
      if (removed > 0) await record(KEY_AUDIT_KINDS.removed, change);
      return provider === undefined
        ? {
            provider: change.provider,
            source: "none",
            variable: null,
            lastFour: null,
            saved: null,
            serverKeyWins: false,
            askAgain: false,
            savingAllowed: options.storedKeys,
          }
        : viewFor(provider);
    },
  };
}
