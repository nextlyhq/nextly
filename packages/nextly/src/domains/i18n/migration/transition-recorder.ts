/**
 * Building the thing that records a localization transition.
 *
 * A path that CREATES a companion needs two pieces: somewhere to put the record,
 * and the locale to put in it. Pairing them here is what stops a caller reaching
 * for `defaultLocale` from whatever config is nearest, which is how a transition
 * ends up labelled with a locale that was never in force.
 *
 * The store is available on its own, because reading, forgetting and unwinding a
 * transition need no locale at all — and have to keep working for an app that no
 * longer configures one, which is exactly the app that owes an unwind.
 *
 * @module domains/i18n/migration/transition-recorder
 */

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import type { Column } from "drizzle-orm";

import type { Logger } from "../../../services/shared/types";
import type { MetaEntry } from "../../meta/services/meta-service";
import {
  IMPLICIT_LANGUAGE,
  localizationFromStoredLanguages,
} from "../config/stored-languages";
import { perLanguageStorageEnabled } from "../per-language-storage";
import { storedLanguageReader } from "../stored-language-reader";

import type { TransitionStateStore } from "./transition-state";

/**
 * Somewhere to record a transition, together with the locale to record.
 *
 * Kept as one value so the two cannot be sourced separately.
 */
export type TransitionRecorder = TransitionStateStore & {
  /** The locale the main table's existing content is in, at the moment of transition. */
  defaultLocale: string;
};

/**
 * The handle callers must supply. Narrower than what `MetaService` ultimately uses, and
 * deliberately so.
 *
 * `MetaService` extends `BaseService`, which also resolves its dialect through
 * `getCapabilities()`, so the cast below is not cosmetic — it asserts a real adapter, not just an
 * object with this one method. Widening this type to match would mean reproducing
 * `DatabaseCapabilities` (a dozen members) in every duck-typed caller, and the callers that reach
 * here are modules which deliberately avoid depending on the adapter package. The assertion is
 * sound because every caller holds a genuine adapter and is merely viewing it through a narrower
 * local interface; it is kept in this one place rather than repeated at each call site.
 */
type MetaCapableAdapter = Pick<DrizzleAdapter, "getDrizzle">;

/** Swallows everything. `MetaService` logs nothing on the paths used here. */
const SILENT_LOGGER: Logger = {
  info: () => {},
  warn: () => {},
  error: () => {},
  debug: () => {},
};

/**
 * Where transitions are recorded, without a locale attached.
 *
 * Reading a record, forgetting one, or unwinding a transition needs somewhere to read and write and
 * nothing else — and all three have to work for an entity whose localization is being turned off,
 * where asking for a default locale would be asking the wrong question and would fail outright for
 * an app that no longer configures one.
 *
 * `logger` is optional because the callers differ in what they have: the CLI carries a real logger,
 * the dev reload path writes through `console`. Neither matters to the record itself.
 */
export async function resolveTransitionStore(
  adapter: MetaCapableAdapter,
  logger: Logger = SILENT_LOGGER
): Promise<TransitionStateStore> {
  const { MetaService } = await import("../../meta/services/meta-service");
  const meta = new MetaService(adapter as DrizzleAdapter, logger);
  return {
    getEntry: key => meta.getEntry(key),
    set: (key, value) => meta.set(key, value),
    insertIfAbsent: (key, value) => meta.insertIfAbsent(key, value),
    compareAndSet: (key, expected, next) =>
      meta.compareAndSet(key, expected, next),
    delete: key => meta.delete(key),
  };
}

/**
 * The records' reader on a Drizzle handle `db` of `dialect`, for a caller that holds the handle
 * and no adapter: a schema apply, which reads a record on the connection, or transaction, it
 * plans on. Read only, and decoded as `MetaService.getEntry` decodes a row.
 */
export async function transitionReaderOn(
  db: unknown,
  dialect: string
): Promise<Pick<TransitionStateStore, "getEntry">> {
  const [{ loadedDialect }, { eq }] = await Promise.all([
    import("../../../database/dialect-tables"),
    import("drizzle-orm"),
  ]);
  // The loaded dialect's own table, as `MetaService` reads it.
  const table = loadedDialect(dialect).tables.nextlyMeta as unknown as {
    key: Column;
  };
  return {
    getEntry: async <T>(key: string): Promise<MetaEntry<T>> => {
      const rows = (await (
        db as {
          select(): {
            from(t: unknown): {
              where(c: unknown): { limit(n: number): Promise<unknown[]> };
            };
          };
        }
      )
        .select()
        .from(table)
        .where(eq(table.key, key))
        .limit(1)) as { value?: unknown }[];
      if (rows.length === 0) return { present: false };
      const raw = rows[0].value;
      if (raw === null || raw === undefined) {
        return { present: true, value: null };
      }
      if (typeof raw !== "string") return { present: true, value: raw as T };
      try {
        return { present: true, value: JSON.parse(raw) as T };
      } catch {
        return { present: true, value: raw as T };
      }
    },
  };
}

/**
 * Attach the configured default locale to a store that has already been resolved.
 *
 * Split out because the two things a provisioning pass needs are not equally available. Every pass
 * needs somewhere to read and write records; only the passes that CREATE a companion also need a
 * locale. An app that has turned localization off entirely still has transitions to unwind, and
 * requiring a locale to reach the record would hide exactly those entities.
 *
 * Undefined when no default locale is configured — an entity cannot be localized without one, so
 * there is no transition to begin, and handing back nothing is more honest than a recorder that
 * would have to invent a language.
 */
export function bindTransitionRecorder(
  store: TransitionStateStore,
  defaultLocale: string | undefined
): TransitionRecorder | undefined {
  if (typeof defaultLocale !== "string" || defaultLocale.length === 0) {
    return undefined;
  }
  return { defaultLocale, ...store };
}

/**
 * The language a transition records the existing content in: the configured default. Under
 * `experimental.perLanguageStorage` a site stores its values under one language even before it
 * configures any, so with none configured it is the default stored in Settings, or the implicit
 * language the site keeps its values under until then. Undefined otherwise: an entity cannot be
 * translated without a language, so there is no transition to begin.
 */
export async function transitionDefaultLocale(
  adapter: DrizzleAdapter,
  config: { localization?: { defaultLocale?: string } }
): Promise<string | undefined> {
  if (configuredDefault(config) === undefined && !perLanguageStorageEnabled()) {
    return undefined;
  }
  return siteDefaultLanguage(adapter, config);
}

/** The default language the configuration declares, where it declares one. */
function configuredDefault(config: {
  localization?: { defaultLocale?: string };
}): string | undefined {
  const configured = config.localization?.defaultLocale;
  return typeof configured === "string" && configured.length > 0
    ? configured
    : undefined;
}

/**
 * The site's default language, as a running site reads it: the one the configuration declares, else
 * the one Settings stores, else the implicit language of a site that has neither.
 */
export async function siteDefaultLanguage(
  adapter: DrizzleAdapter,
  config: { localization?: { defaultLocale?: string } }
): Promise<string> {
  const configured = configuredDefault(config);
  if (configured !== undefined) return configured;
  const stored = localizationFromStoredLanguages(
    await storedLanguageReader(adapter).rows()
  );
  return stored?.defaultLocale ?? IMPLICIT_LANGUAGE.code;
}
