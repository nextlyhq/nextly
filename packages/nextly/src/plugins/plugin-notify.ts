/**
 * Building one plugin's `ctx.notify`: its emails to the site's owners, of the
 * events it declared in `contributes.superAdminEmails` and nothing else.
 *
 * Present only for a plugin that declares an event, as `ctx.notices` is only
 * for one that declares Inbox kinds. Bound to the plugin's boot-time name,
 * which its declarations were published under and its limits are counted
 * by, so a plugin that renames itself in `init` neither escapes its count nor
 * takes another plugin's events. Every guard is in
 * `domains/email/plugin-super-admin-email`; this file only gives it the site.
 *
 * Loads nothing heavy until a call needs it: every test that builds a
 * plugin's context loads this file.
 *
 * @module plugins/plugin-notify
 */
import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";

import { getService } from "../di/service-access";
import {
  PLUGIN_SUPER_ADMIN_EMAIL_ACTIVITY_COLLECTION,
  sendPluginSuperAdminEmail,
  type PluginNotifyApi,
  type PluginSuperAdminEmailDeps,
} from "../domains/email/plugin-super-admin-email";
import { deployProductionAddresses } from "../domains/environments/production-addresses";
import type { PluginSuperAdminEmailLimits } from "../domains/limits/plugin-super-admin-email-limits";
import { getNextlyLogger } from "../observability/logger";
import { getPublicOrigin } from "../shared/lib/get-base-url";

import { pluginTransactionInFlow } from "./database/plugin-transaction-in-flow";
import {
  isVerifiedBootedNextlyPlugin,
  pluginDisplayLabel,
} from "./plugin-label";
import { publishedSuperAdminEmails } from "./validate-super-admin-emails";

/**
 * The `notify` a plugin's server context carries: present only for a plugin
 * that declares an email to the owners.
 */
export function pluginNotifyOf(
  plugin:
    | { contributes?: { superAdminEmails?: readonly unknown[] } }
    | undefined,
  /** The plugin's boot-time name, which its declarations were published under. */
  owner: string
): { notify?: PluginNotifyApi } {
  return plugin?.contributes?.superAdminEmails?.length
    ? { notify: createPluginNotify(owner) }
    : {};
}

/** The `ctx.notify` of the plugin booted as `owner`. */
function createPluginNotify(owner: string): PluginNotifyApi {
  // Built at the first send, from the site this context was built for, and
  // kept for this context's life, as `ctx.limits` is.
  // The building itself is kept, not only its result, so two first sends at
  // once share one limiter, and a release finds the reservation it made.
  let built: PluginSuperAdminEmailLimits | undefined;
  let building: Promise<PluginSuperAdminEmailLimits> | undefined;
  const limits = (): Promise<PluginSuperAdminEmailLimits> => {
    building ??= (async () => {
      const [{ createPluginSuperAdminEmailLimits }, { ownerEmailLimiterDeps }] =
        await Promise.all([
          import("../domains/limits/plugin-super-admin-email-limits"),
          import("./limits/plugin-limits"),
        ]);
      built = createPluginSuperAdminEmailLimits(ownerEmailLimiterDeps());
      return built;
    })().catch((error: unknown) => {
      // A build that failed is tried again by the next send.
      building = undefined;
      throw error;
    });
    return building;
  };
  return {
    superAdmins: input =>
      sendPluginSuperAdminEmail(
        siteSuperAdminEmailDeps(owner, limits, () => built?.shared ?? false),
        {
          name: owner,
          // The declarations the start checked, read per call, so a reload
          // that changes them is what the next call sends by.
          declared: publishedSuperAdminEmails().get(owner) ?? new Map(),
        },
        input
      ),
  };
}

/** The host of an origin, lowercased, or undefined for one that isn't a URL. */
function hostOf(origin: string | null): string | undefined {
  if (origin === null) return undefined;
  try {
    return new URL(origin).hostname.toLowerCase();
  } catch {
    return undefined;
  }
}

/**
 * What sending reads and writes on this site, for the plugin booted as
 * `owner`: the site's own services, each reached when the step needs it.
 */
function siteSuperAdminEmailDeps(
  owner: string,
  limits: () => Promise<PluginSuperAdminEmailLimits>,
  storeShared: () => boolean
): PluginSuperAdminEmailDeps {
  const adapter = () => getService("adapter");
  return {
    inTransaction: () =>
      pluginTransactionInFlow() !== undefined ||
      adapter().transactionOpenInFlow(),
    environment: async () => {
      const { currentSiteEnvironment } = await import(
        "../domains/environments/current"
      );
      return currentSiteEnvironment();
    },
    turnedOff: async (plugin, event) => {
      const { superAdminEmailTurnedOff } = await import(
        "../domains/email/plugin-super-admin-email-choices"
      );
      return superAdminEmailTurnedOff(getService("metaService"), plugin, event);
    },
    emailConfigured: () => getService("emailService").isConfigured(),
    owners: async () => {
      const { ownerAddresses } = await import(
        "../domains/email/staff-addresses"
      );
      return ownerAddresses(adapter());
    },
    alreadySent: async entityId => {
      const rows = await adapter().select<{ id: unknown }>("activity_log", {
        columns: ["id"],
        where: {
          and: [
            {
              column: "collection",
              op: "=",
              value: PLUGIN_SUPER_ADMIN_EMAIL_ACTIVITY_COLLECTION,
            },
            { column: "entryId", op: "=", value: entityId },
          ],
        },
        limit: 1,
      });
      return rows.length > 0;
    },
    reserve: async (plugin, event, perDay, dedupeKey) =>
      (await limits()).reserve(plugin, event, perDay, dedupeKey),
    sent: async (plugin, event, dedupeKey) =>
      (await limits()).sent(plugin, event, dedupeKey),
    release: async reservation => (await limits()).release(reservation),
    storeShared,
    transaction: work => adapter().transaction(work),
    recordActivity: async (tx: TransactionContext, activity) => {
      const { recordSettingsActivity } = await import(
        "../domains/audit/record-settings-activity"
      );
      // The System sent it, on the plugin's behalf: no person did. Required,
      // so a row that can't be written takes the queued emails down with it.
      await recordSettingsActivity(
        {
          action: "run",
          collection: PLUGIN_SUPER_ADMIN_EMAIL_ACTIVITY_COLLECTION,
          entityId: activity.entityId,
          entityTitle: activity.entityTitle,
          metadata: activity.metadata,
          bySite: true,
          required: true,
        },
        { tx: tx.getDrizzle() }
      );
    },
    queue: async (tx, email) => {
      const { pluginOwnerEmailScope, scopedSender } = await import(
        "../domains/email/send-claims"
      );
      // Core's own scope for this plugin's owner emails, never the plugin's:
      // its queued-email reads and observers never see the owners reached.
      const queued = await scopedSender(
        getService("emailService"),
        pluginOwnerEmailScope(owner)
      ).queueInCoreTransaction(tx, email);
      // An email to an account erased since the owners were read is stored
      // cancelled, and never goes.
      return queued.state !== "cancelled";
    },
    // The admin's public origin and the deploy's production addresses: read
    // from the deploy and the config, never the database.
    ownHosts: () => {
      const hosts = new Set<string>();
      for (const origin of [
        getPublicOrigin(),
        ...deployProductionAddresses(),
      ]) {
        const host = hostOf(origin);
        if (host !== undefined) hosts.add(host);
      }
      return hosts;
    },
    site: async () => {
      const { ownerEmailSiteName } = await import(
        "../domains/command-door/ai-access-owner-email"
      );
      const settings = await getService("generalSettingsService").getSettings();
      const origin = getPublicOrigin();
      return {
        name: ownerEmailSiteName({ name: settings.applicationName, origin }),
        origin,
      };
    },
    displayLabel: pluginDisplayLabel,
    // Checked against the package installed under the name, and the code that
    // defined the plugin booted under it.
    nextlyPackageVerified: name => isVerifiedBootedNextlyPlugin(name),
    log: getNextlyLogger(),
  };
}
