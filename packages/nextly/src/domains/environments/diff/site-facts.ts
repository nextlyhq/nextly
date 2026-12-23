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
 * - Each setup fact is told only to someone the screen that shows it would
 *   show it to, decided before anything is read: the setup at all with the
 *   settings readers' permission (`read-settings`, as Settings ›
 *   Environments asks); the plugins and the storage kind to a super admin, as
 *   System health tells them; the email provider with
 *   `read-email-providers`, or to a super admin. A fact withheld is null:
 *   not readable. The storage fingerprint goes to every settings reader: it
 *   says nothing of where the media is, only whether two sites share it.
 *
 * @module domains/environments/diff/site-facts
 * @experimental
 */
import type { ReadAccessCaller } from "../../../auth/entity-read-access";
import { getService } from "../../../di/service-access";
import { NextlyError } from "../../../errors/nextly-error";
import { getCoreVersion } from "../../../plugins/core-version";
import { readableSlugAllowlist } from "../../../services/lib/readable-slug-allowlist";
import { readEmailHealth } from "../../health/email-health";
import { pluginsHealth } from "../../health/runtime-health";
import { reportedSchemaVersion } from "../../schema/schema-version";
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
  /** @throws NextlyError (`FORBIDDEN`) for a caller without `read-settings`. */
  setup(): Promise<SiteSetupFacts>;
}

/**
 * What the setup's gates ask of the caller: the questions the site's one
 * access decision answers for it, as the run path's caller asks them.
 *
 * @experimental
 */
export interface SiteFactsCaller {
  holds(permission: string): Promise<boolean>;
  isSuperAdmin(): Promise<boolean>;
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

async function readSetup(caller: SiteFactsCaller): Promise<SiteSetupFacts> {
  // Preconditions, before anything is read: who may be told the setup, and
  // which of its facts.
  if (!(await caller.holds("read-settings"))) {
    throw NextlyError.forbidden({
      logContext: { reason: "site-setup-without-read-settings" },
    });
  }
  const superAdmin = await caller.isSuperAdmin();
  const providerShown =
    superAdmin || (await caller.holds("read-email-providers"));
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
    plugins: superAdmin ? pluginsHealth(config.plugins) : null,
    email: {
      provider: providerShown ? { kind: email.provider } : null,
      catchAllSet: catchAll !== null,
    },
    webhooks: state.defaults.webhooks,
    storage: {
      kind: superAdmin ? (storageType().type ?? "unknown") : null,
      // Where the site keeps its media now, else where its stamp says it did.
      fingerprint:
        thisStorageFingerprint() ?? state.stamp?.storageFingerprint ?? null,
    },
    changedDefaults: changedSafetyDefaults(state.environment, state.defaults),
  };
}

/**
 * The running site's facts as one caller may be told them, read from its
 * services when asked: the door makes one for each caller, from the caller
 * its run path judges (`caller`) and the same caller as the read decision
 * takes it (`reader`).
 *
 * @experimental
 */
export function siteFactsFor(
  reader: ReadAccessCaller,
  caller: SiteFactsCaller
): SiteFacts {
  return Object.freeze<SiteFacts>({
    schema: () => readSchema(reader),
    setup: () => readSetup(caller),
  });
}
