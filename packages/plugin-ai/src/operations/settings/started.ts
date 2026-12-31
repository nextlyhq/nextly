import { NextlyError, type PluginContext } from "@nextlyhq/plugin-sdk";

import type { SettingsSaveDeps } from "../../budgets/save";
import { sealedValuesOf } from "../../keys/sealing";
import { createKeyStore, type KeyStore } from "../../keys/store";
import { createRoleStore, type RoleStore } from "../../roles/store";
import type { AIRuntime } from "../../runtime";

/**
 * What the AI settings' operations and summary reach once the plugin has
 * started: the plugin's database, and the key and role stores over it, as
 * the settings' own routes build them, and what the budgets' save reaches.
 * Kept at the start, since an
 * operation's run is handed the run's context, not the plugin's.
 */
export interface SettingsSite {
  readonly db: PluginContext["db"];
  readonly keys: KeyStore;
  readonly roles: RoleStore;
  readonly budgetsDeps: SettingsSaveDeps;
}

/** The site each runtime's plugin started with. */
const started = new WeakMap<AIRuntime, SettingsSite>();

/** Keeps what the settings reach, when `runtime`'s plugin starts. */
export function startSettings(runtime: AIRuntime, ctx: PluginContext): void {
  started.set(runtime, {
    db: ctx.db,
    keys: createKeyStore(runtime.options, {
      db: ctx.db,
      sealed: () => sealedValuesOf(ctx),
      audit: () => ctx.audit,
      logger: ctx.logger,
    }),
    roles: createRoleStore(runtime.options, {
      db: ctx.db,
      audit: () => ctx.audit,
    }),
    budgetsDeps: { db: ctx.db, audit: () => ctx.audit },
  });
}

/**
 * What the settings reach for `runtime`; refused before its plugin has
 * started, which a running site's never is.
 */
export function settingsSiteOf(runtime: AIRuntime): SettingsSite {
  const site = started.get(runtime);
  if (site === undefined) {
    throw NextlyError.serviceUnavailable({
      publicMessage: "AI isn't ready yet: the AI plugin hasn't started.",
      logContext: { reason: "ai-settings-not-started" },
    });
  }
  return site;
}
