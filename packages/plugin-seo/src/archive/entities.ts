/**
 * The SEO plugin's collections, settings Single and settings as an archive
 * carries them.
 *
 * Core carries a plugin's collections and Singles as content unless the
 * plugin labels them, so each one that holds anything else is labelled
 * here:
 *
 * - the redirects are content, but for how often and when the Proxy last
 *   answered each (traffic) and the name of the person who added it;
 * - the SEO of pages built in code is content, but for whether the route
 *   has called the metadata function and what its code supplied, which this
 *   site's code answers again as it serves the pages;
 * - what each entry's route supplied in code is this site's own record of
 *   its code, and the two collections earlier versions kept the address
 *   record and the not-found log in are retired: all three stay home;
 * - the settings Single is settings, but for the production addresses and
 *   the verification codes, which describe this site and travel only in its
 *   backup.
 *
 * The plugin's settings are its connections' state: the credentials, sealed
 * and secret; how the last attempts went and the last report read, which
 * belong to this site's connections; and whether the Overview's checklist
 * is hidden, a setting.
 *
 * @module archive/entities
 */
import type {
  PluginArchiveDeclaration,
  PluginArchiveEntity,
  PluginArchiveRowLabel,
} from "@nextlyhq/plugin-sdk";

import { addressRecordCollection } from "../address-record/collection";
import { codePagesCollection } from "../code-pages/collection";
import type { ConnectionSettings } from "../connections/store";
import { notFoundCollection } from "../not-found/collection";
import { REDIRECTS_SLUG } from "../redirects/collection";
import { routeValuesCollection } from "../route-values/collection";
import { SEO_SETTINGS_SLUG } from "../settings/contract";

/** What the site keeps for itself, whole. */
const STAYS_HOME: PluginArchiveEntity = { label: "runtime" };

/**
 * A page built in code names its share image by its address, in a text
 * field: the address it has where the archive lands, when the import moved
 * the file.
 */
const shareImageAddress: PluginArchiveEntity["references"] = {
  ogImage: {
    visit: (value, at) =>
      typeof value === "string" && value !== ""
        ? (at({ url: value }) ?? value)
        : value,
  },
};

/** Each collection that holds more than content, by the slug it declares. */
export function seoCollections(): NonNullable<
  PluginArchiveDeclaration["collections"]
> {
  return {
    [REDIRECTS_SLUG]: {
      label: "content",
      fields: { hits: "runtime", lastHit: "runtime", addedBy: "personal" },
    },
    [codePagesCollection().slug]: {
      label: "content",
      fields: { connected: "runtime", codeValues: "runtime" },
      references: shareImageAddress,
    },
    [routeValuesCollection().slug]: STAYS_HOME,
    [addressRecordCollection().slug]: STAYS_HOME,
    [notFoundCollection().slug]: STAYS_HOME,
  };
}

/** The settings Single, by the slug it declares. */
export const SEO_SINGLES: NonNullable<PluginArchiveDeclaration["singles"]> = {
  [SEO_SETTINGS_SLUG]: {
    label: "settings",
    siteSpecific: ["productionAddresses", "verificationCodes"],
  },
};

/**
 * Each settings key's label. Typed by the settings' own keys, so a key added
 * to them fails to compile until it is labelled here.
 */
export const SEO_SETTINGS_LABELS: Record<
  keyof ConnectionSettings,
  PluginArchiveRowLabel
> = {
  // The credentials, which core seals; secret whatever is said here.
  indexNowKey: "secret",
  searchConsole: "secret",
  searchConsolePending: "secret",
  // This site's own connections: how they last went and what they read.
  indexNowLast: "runtime",
  indexNowKeyCheck: "runtime",
  indexNowKeyCheckUntil: "runtime",
  // The addresses noted while this site was held, still to be told.
  indexNowWaiting: "runtime",
  searchConsoleFailed: "runtime",
  searchConsoleReport: "runtime",
  importedAt: "runtime",
  checklistHidden: "settings",
};
