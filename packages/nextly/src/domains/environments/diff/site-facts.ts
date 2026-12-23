/**
 * The running site's own facts that a comparison of two sites reads and the
 * Direct API does not answer: which collections and Singles its schema has,
 * and how it is set up.
 *
 * - The schema's collections and Singles come from the schema registries,
 *   which create nothing: never from reading every Single, which creates
 *   one that has no document yet. Only those the reader's own lists show
 *   are named (`readableSlugAllowlist`, as the collection and Single list
 *   endpoints scope theirs), so a collection the reader may not see is
 *   never named or counted; its entries are then read as the person.
 * - The setup is read where each fact's own reader reads it: the
 *   environment and its defaults from the environment service, the schema
 *   version as `nextly migrate status` reports it, email as System health
 *   names it, the catch-all address only as set or not, storage as its kind
 *   and its fingerprint, never where it is. Roles are not here: they are
 *   read as the person, through the Direct API.
 *
 * @module domains/environments/diff/site-facts
 * @experimental
 */
import type { ReadAccessCaller } from "../../../auth/entity-read-access";
import { getService } from "../../../di/service-access";
import { getCoreVersion } from "../../../plugins/core-version";
import { readEmailHealth } from "../../health/email-health";
import { pluginsHealth } from "../../health/runtime-health";
import { reportedSchemaVersion } from "../../schema/schema-version";
import { readableSlugAllowlist } from "../../../services/lib/readable-slug-allowlist";
import { readCatchAllAddress } from "../catch-all/store";
import { currentSiteEnvironment, thisStorageFingerprint } from "../current";
import { changedSafetyDefaults } from "../defaults";

import type { SiteSetupSummary } from "./setup";

/**
 * The site's collections and Singles, by slug, as its schema has them, with
 * the field a collection's entries are titled by, where it names one.
 *
 * @experimental
 */
export interface SiteSchemaScopes {
  readonly collections: readonly {
    readonly slug: string;
    readonly titleField: string | null;
  }[];
  readonly singles: readonly { readonly slug: string }[];
}

/** The site's setup as `sites diff` compares it, roles aside. @experimental */
export type SiteSetupFacts = Omit<SiteSetupSummary, "roles">;

/** @experimental */
export interface SiteFacts {
  schema(): Promise<SiteSchemaScopes>;
  setup(): Promise<SiteSetupFacts>;
}

/** A collection's title field from its admin settings, where it names one. */
function titleFieldOf(admin: unknown): string | null {
  if (typeof admin !== "object" || admin === null) return null;
  const field = (admin as { useAsTitle?: unknown }).useAsTitle;
  return typeof field === "string" && field !== "" ? field : null;
}

/** The collections and Singles `reader`'s own lists show, from the registries. */
async function readSchema(reader: ReadAccessCaller): Promise<SiteSchemaScopes> {
  const [collections, singles, readableCollections, readableSingles] =
    await Promise.all([
      getService("collectionRegistryService").getAllCollectionsForRead(),
      getService("singleRegistryService").getAllSinglesForRead(),
      readableSlugAllowlist(reader, "collection"),
      readableSlugAllowlist(reader, "single"),
    ]);
  // A reader is always named here, so each allowlist is a list; an
  // unreadable registry answers an empty one, which names nothing.
  const shown = (allowed: readonly string[] | undefined) =>
    new Set(allowed ?? []);
  const collectionsShown = shown(readableCollections);
  const singlesShown = shown(readableSingles);
  return {
    collections: collections
      .filter(collection => collectionsShown.has(collection.slug))
      .map(collection => ({
        slug: collection.slug,
        titleField: titleFieldOf(collection.admin),
      })),
    singles: singles
      .filter(single => singlesShown.has(single.slug))
      .map(single => ({ slug: single.slug })),
  };
}

async function readSetup(): Promise<SiteSetupFacts> {
  const adapter = getService("adapter");
  const config = getService("config");
  // System health's own storage reader, loaded only when a setup is read.
  const { storageType } = await import(
    "../../../services/dashboard/system-health-source"
  );
  const [state, schemaVersion, email, catchAll] = await Promise.all([
    currentSiteEnvironment(),
    reportedSchemaVersion(adapter.getDrizzle(), adapter.dialect),
    readEmailHealth(
      adapter.getDrizzle(),
      adapter.dialect,
      config.email?.providerConfig?.provider
    ),
    readCatchAllAddress(getService("metaService")),
  ]);
  return {
    nextly: getCoreVersion(),
    schemaVersion,
    environment: state.environment,
    plugins: pluginsHealth(config.plugins),
    email: { provider: email.provider, catchAllSet: catchAll !== null },
    webhooks: state.defaults.webhooks,
    storage: {
      kind: storageType().type ?? null,
      // Where the site keeps its media now, else where its stamp says it did.
      fingerprint:
        thisStorageFingerprint() ?? state.stamp?.storageFingerprint ?? null,
    },
    changedDefaults: changedSafetyDefaults(state.environment, state.defaults),
  };
}

/**
 * The running site's facts as `reader` may be told them, read from its
 * services when asked: the door makes one for each caller.
 *
 * @experimental
 */
export function siteFactsFor(reader: ReadAccessCaller): SiteFacts {
  return Object.freeze<SiteFacts>({
    schema: () => readSchema(reader),
    setup: readSetup,
  });
}
