/**
 * General Settings Service
 *
 * Manages the `site_settings` singleton row — a single record
 * (id = 'default') that stores application-level configuration:
 * application name, site URL, admin email, timezone, and display formats.
 *
 * The row is followed rather than read on every use
 * (`shared/lib/followed-value`): one admin screen asks for it a dozen times or
 * more (every JSON answer reads the timezone, the admin's branding reads the
 * name and logo), and it is the same row for every reader. So this process
 * reads it at most once per {@link GENERAL_SETTINGS_READ_INTERVAL_MS}, shares
 * a read under way with every caller that arrives meanwhile, and reads it
 * again at once after a write made here. A change saved through another
 * instance is seen here within the interval.
 *
 * Two kinds of reader read the row itself instead
 * (`getSettings({ fresh: true })`), never answering with a kept copy:
 * - a decision that guards access: preview-link revocation, and where a
 *   preview link sends its holder, must reflect a change made elsewhere a
 *   moment ago;
 * - a read that fills a cache outside this process whose expiry another
 *   instance's save drives: the public site settings pages render
 *   (`Nextly.publicSiteSettings()`) are cached under the tag a save expires,
 *   and a refill made here from a copy older than that save would be kept
 *   until the next one.
 *
 * @module services/general-settings/general-settings-service
 * @since 1.0.0
 */

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { eq, sql } from "drizzle-orm";

import type { RequestActor } from "../../auth/request-actor";
import { loadedDialect } from "../../database/dialect-tables";
import { lockActivityActor } from "../../domains/audit/activity-actor-lock";
import { rowLockServer } from "../../domains/audit/audit-log-writer";
import { recordSettingsActivity } from "../../domains/audit/record-settings-activity";
import { safeValueChanges } from "../../domains/audit/safe-values";
import { flushContentChange } from "../../domains/flush-content-change";
import { PLUGIN_SETTINGS_ACTIVITY_COLLECTION as SITE_SETTINGS_ACTIVITY_COLLECTION } from "../../domains/plugins/settings-activity";
import { nextlySiteSettingsTags } from "../../runtime/cache/nextly-tags";
import type {
  GeneralSettingsRecord,
  GeneralSettingsUpdate,
} from "../../schemas/site-settings/types";
import {
  followedState,
  followValue,
  markFollowedChanged,
  type FollowedState,
} from "../../shared/lib/followed-value";
import { LockedBaseline } from "../../shared/lib/locked-baseline";
import { sameStoredValue } from "../../shared/lib/same-stored-value";
import { BaseService } from "../base-service";
import type { Logger } from "../shared";

const SETTINGS_ID = "default";

/**
 * How long one read of the settings row is reused by this process: the bound
 * on how long a change saved through another instance goes unseen here. The
 * same bound the registry follows (`SCHEMA_VERSION_READ_INTERVAL_MS`).
 */
export const GENERAL_SETTINGS_READ_INTERVAL_MS = 2000;

/** This process's reads of each database's settings row. */
function settingsState(): FollowedState<GeneralSettingsRecord> {
  return followedState<GeneralSettingsRecord>("__nextly_generalSettings");
}

/**
 * A copy of a kept record for one caller, so a caller that changes what it
 * was handed changes nothing another caller is handed.
 */
function copyOf(record: GeneralSettingsRecord): GeneralSettingsRecord {
  return { ...record, updatedAt: new Date(record.updatedAt.getTime()) };
}

function emptyRecord(): GeneralSettingsRecord {
  return {
    id: SETTINGS_ID,
    applicationName: null,
    siteUrl: null,
    adminEmail: null,
    timezone: null,
    dateFormat: null,
    timeFormat: null,
    logoUrl: null,
    customSidebarGroups: null,
    pluginPlacements: null,
    previewTokenGeneration: 0,
    updatedAt: new Date(),
  };
}

export interface CustomSidebarGroup {
  slug: string;
  name: string;
  icon?: string;
}

/**
 * Which of the site's settings a row is about: the General settings screen's,
 * or the admin's custom sidebar groups, saved on their own.
 */
type SettingsArea = "general" | "sidebar-groups";

/**
 * The settings a write can move, by the name the request and the row both
 * use. Compared as stored, never recorded: an address or a URL is a value.
 */
const SETTING_KEYS = [
  "applicationName",
  "siteUrl",
  "adminEmail",
  "timezone",
  "dateFormat",
  "timeFormat",
  "logoUrl",
  "customSidebarGroups",
  "pluginPlacements",
] as const;

/**
 * The settings `data` moves, compared with the row as it stood, read under
 * the save's lock on it: a value written as it stands is no change.
 */
function settingsMoved(
  before: LockedBaseline<Record<string, unknown>>,
  data: Partial<GeneralSettingsUpdate>
): string[] {
  return SETTING_KEYS.filter(
    // Every one is a text column, the lists included, stored as the JSON
    // text they are sent as: compared verbatim.
    key => key in data && !sameStoredValue(before.value[key], data[key], "text")
  );
}

export class GeneralSettingsService extends BaseService {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private siteSettings: any;

  constructor(adapter: DrizzleAdapter, logger: Logger) {
    super(adapter, logger);

    switch (this.dialect) {
      case "postgresql":
      case "mysql":
      case "sqlite":
        // The loaded dialect's own table, so only that dialect's file is
        // imported; `createAdapter` loads it.
        this.siteSettings = loadedDialect(this.dialect).tables.siteSettings;
        break;
      default:
        throw new Error(`Unsupported dialect: ${String(this.dialect)}`);
    }
  }

  private toRecord(row: Record<string, unknown>): GeneralSettingsRecord {
    return {
      id: row.id as string,
      applicationName: (row.applicationName as string) ?? null,
      siteUrl: (row.siteUrl as string) ?? null,
      adminEmail: (row.adminEmail as string) ?? null,
      timezone: (row.timezone as string) ?? null,
      dateFormat: (row.dateFormat as string) ?? null,
      timeFormat: (row.timeFormat as string) ?? null,
      logoUrl: (row.logoUrl as string) ?? null,
      customSidebarGroups: (row.customSidebarGroups as string) ?? null,
      pluginPlacements: (row.pluginPlacements as string) ?? null,
      // A database that predates the column reads back `undefined` until the
      // reconcile adds it, and generation 0 is what every token minted before
      // any revoke carries — so the default keeps those links working rather
      // than refusing them all until the next migrate.
      previewTokenGeneration:
        typeof row.previewTokenGeneration === "number"
          ? row.previewTokenGeneration
          : 0,
      updatedAt:
        row.updatedAt instanceof Date
          ? row.updatedAt
          : new Date(row.updatedAt as string | number),
    };
  }

  /**
   * Retrieve the current general settings.
   * Returns an all-null record if the singleton row has not been saved yet.
   *
   * As this process last read them, within
   * {@link GENERAL_SETTINGS_READ_INTERVAL_MS}, and at once after a write
   * made here. `fresh` reads the row now, sharing no read begun before this
   * call: for a decision that guards access, which must reflect a change
   * another instance made a moment ago. What a fresh read finds is kept for
   * every later caller too.
   *
   * A read that fails rejects every caller that shared it and is not kept,
   * so the next caller reads again.
   */
  async getSettings(
    options: { fresh?: boolean } = {}
  ): Promise<GeneralSettingsRecord> {
    const record = await followValue(
      settingsState(),
      this.adapter,
      () => this.readSettings(),
      {
        intervalMs: GENERAL_SETTINGS_READ_INTERVAL_MS,
        ...(options.fresh === true ? { alone: true } : {}),
      }
    );
    return copyOf(record ?? emptyRecord());
  }

  /** One read of the singleton row. */
  private async readSettings(): Promise<GeneralSettingsRecord> {
    const rows = await this.db.select().from(this.siteSettings).limit(1);

    if (!rows || rows.length === 0) {
      return emptyRecord();
    }

    return this.toRecord(rows[0]);
  }

  /**
   * Get the configured IANA timezone identifier, as {@link getSettings}
   * last read it: a timezone saved through another instance renders here
   * within {@link GENERAL_SETTINGS_READ_INTERVAL_MS}.
   */
  async getTimezone(): Promise<string | null> {
    const settings = await this.getSettings();
    return settings.timezone;
  }

  /**
   * The current preview-link revocation generation.
   *
   * Read from the row on every mint and every verification, never from a
   * kept copy, so a revoke made through any instance reaches sessions already
   * in flight at once rather than only new links.
   */
  async getPreviewTokenGeneration(): Promise<number> {
    const settings = await this.getSettings({ fresh: true });
    return settings.previewTokenGeneration;
  }

  /**
   * Invalidate every preview link ever issued, and return the new generation.
   *
   * The increment is computed by the DATABASE rather than read-then-written,
   * so two administrators revoking at once cannot both write the same value
   * and leave one of the two revocations undone.
   *
   * Creates the singleton row when it does not exist yet: an installation that
   * has never opened the settings form still has to be able to revoke, and
   * generation 1 correctly refuses tokens minted at the implicit 0.
   */
  async revokeAllPreviewTokens(): Promise<number> {
    try {
      const existing = await this.db.select().from(this.siteSettings).limit(1);

      if (!existing || existing.length === 0) {
        await this.db.insert(this.siteSettings).values({
          id: SETTINGS_ID,
          previewTokenGeneration: 1,
          updatedAt: new Date(),
        });
        return 1;
      }

      await this.db
        .update(this.siteSettings)
        .set({
          previewTokenGeneration: sql`${this.siteSettings.previewTokenGeneration} + 1`,
          updatedAt: new Date(),
        })
        .where(eq(this.siteSettings.id, SETTINGS_ID));
    } finally {
      // Whatever the write did, the copy read before it is not trusted.
      markFollowedChanged(settingsState());
    }

    return this.getPreviewTokenGeneration();
  }

  /**
   * Upsert the general settings singleton row.
   * Only the provided fields are updated; omitted fields are left unchanged.
   * If the row doesn't exist yet, it is created with the provided values.
   */
  async updateSettings(
    data: Partial<GeneralSettingsUpdate>,
    actor?: RequestActor | null,
    area: SettingsArea = "general"
  ): Promise<GeneralSettingsRecord> {
    const now = new Date();

    try {
      // The write and its activity row in one transaction: the row names the
      // settings that moved, and commits with them or not at all.
      await this.withTransaction(tx =>
        this.writeSettings(tx, data, now, actor, area)
      );
    } finally {
      // Read again by the next caller here, so it answers with this write.
      markFollowedChanged(settingsState());
    }

    // Pages that show the site's name, address, logo or time zone are cached
    // under the settings tag, so every saved change expires it. Best-effort:
    // the write is committed, so a cache failure is logged, never thrown.
    await flushContentChange(
      { tags: nextlySiteSettingsTags() },
      this.logger,
      "a site settings write"
    );

    return this.getSettings();
  }

  /**
   * The update or insert {@link updateSettings} makes, in `tx`, and the row
   * that records it, naming the settings whose stored value moved.
   */
  private async writeSettings(
    tx: unknown,
    data: Partial<GeneralSettingsUpdate>,
    now: Date,
    actor: RequestActor | null | undefined,
    area: SettingsArea
  ): Promise<void> {
    const db = tx as typeof this.db;
    // The person first, before the settings row (`lockActivityActor`).
    await lockActivityActor(tx, actor, this.adapter, this.dialect);
    // The settings row as it stands, read under the exclusive lock on it
    // that the write below then holds until it commits: a plain read, even
    // in this transaction, lets another save commit between it and the
    // write, and setting a value back to what that read saw would then
    // record nothing. A locking read also reads what is committed now on
    // MySQL, not a snapshot. A first save finds no row to lock; a second
    // first save at the same moment then fails on the row's key rather
    // than committing a wrong record.
    const existing = await LockedBaseline.read<Record<string, unknown>[]>(
      db.select().from(this.siteSettings).limit(1),
      rowLockServer(this.adapter, this.dialect)
    );

    const hasRow = existing.value.length > 0;
    const stored = LockedBaseline.derive(existing, rows => rows[0] ?? {});
    const moved = settingsMoved(stored, data);
    // The site's name is the one setting here whose before and after a row
    // keeps (the short list of safe settings): its public name, which every
    // visitor sees. The rest, an address or a URL among them, by name only.
    const values = moved.includes("applicationName")
      ? safeValueChanges(
          {
            trail: "activity",
            kind: SITE_SETTINGS_ACTIVITY_COLLECTION,
            area,
          },
          [
            {
              field: "applicationName",
              before: LockedBaseline.derive(
                stored,
                row => row.applicationName ?? null
              ),
              after: data.applicationName ?? null,
            },
          ]
        )
      : undefined;
    await recordSettingsActivity(
      {
        action: "update",
        collection: SITE_SETTINGS_ACTIVITY_COLLECTION,
        entityId: SETTINGS_ID,
        entityTitle: "Site settings",
        changedFields: moved,
        metadata: { area },
        ...(values ? { values } : {}),
        actor,
      },
      { tx }
    );

    if (hasRow) {
      // Build update payload — only include keys that were explicitly provided
      const updateData: Record<string, unknown> = { updatedAt: now };
      if ("applicationName" in data)
        updateData.applicationName = data.applicationName ?? null;
      if ("siteUrl" in data) updateData.siteUrl = data.siteUrl ?? null;
      if ("adminEmail" in data) updateData.adminEmail = data.adminEmail ?? null;
      if ("timezone" in data) updateData.timezone = data.timezone ?? null;
      if ("dateFormat" in data) updateData.dateFormat = data.dateFormat ?? null;
      if ("timeFormat" in data) updateData.timeFormat = data.timeFormat ?? null;
      if ("logoUrl" in data) updateData.logoUrl = data.logoUrl ?? null;
      if ("customSidebarGroups" in data)
        updateData.customSidebarGroups = data.customSidebarGroups ?? null;
      if ("pluginPlacements" in data)
        updateData.pluginPlacements = data.pluginPlacements ?? null;

      await db
        .update(this.siteSettings)
        .set(updateData)
        .where(eq(this.siteSettings.id, SETTINGS_ID));
    } else {
      await db.insert(this.siteSettings).values({
        id: SETTINGS_ID,
        applicationName: data.applicationName ?? null,
        siteUrl: data.siteUrl ?? null,
        adminEmail: data.adminEmail ?? null,
        timezone: data.timezone ?? null,
        dateFormat: data.dateFormat ?? null,
        timeFormat: data.timeFormat ?? null,
        logoUrl: data.logoUrl ?? null,
        customSidebarGroups: data.customSidebarGroups ?? null,
        pluginPlacements: data.pluginPlacements ?? null,
        updatedAt: now,
      });
    }
  }

  /**
   * Parse the stored JSON string into an array of custom sidebar groups.
   * Returns an empty array if no groups are stored or JSON is invalid.
   */
  getCustomSidebarGroups(
    settings: GeneralSettingsRecord
  ): CustomSidebarGroup[] {
    if (!settings.customSidebarGroups) return [];
    try {
      const parsed = JSON.parse(settings.customSidebarGroups);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  /**
   * Replace all custom sidebar groups with the provided array.
   * Persists as a JSON string in the `custom_sidebar_groups` column.
   */
  async updateCustomSidebarGroups(
    groups: CustomSidebarGroup[],
    actor?: RequestActor | null
  ): Promise<CustomSidebarGroup[]> {
    const json = JSON.stringify(groups);
    await this.updateSettings(
      { customSidebarGroups: json },
      actor,
      "sidebar-groups"
    );
    return groups;
  }
}
