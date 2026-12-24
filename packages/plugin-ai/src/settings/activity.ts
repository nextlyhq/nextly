/**
 * The one recorder of AI settings changes: every save of a key, a role, the
 * budgets or the prices writes its activity row here, from whichever door
 * it came through (the admin's routes, `settings` or `api`, or the command
 * line, `cli`), so each save is recorded once and the same way.
 *
 * A row names who, the door and what changed; never a key, any part of one,
 * or a digest of one. The callers pass what changed; the door is added here.
 *
 * @module settings/activity
 */
import type { PluginAuditApi } from "@nextlyhq/plugin-sdk";

/** Who changed an AI setting, and through which door. */
export interface SettingsChangeBy {
  readonly actorUserId: string | null;
  /** `settings` for the admin, `api` for an API key, `cli` for the command line. */
  readonly via: "settings" | "api" | "cli";
  /** The request it came with, when it came over HTTP. */
  readonly request?: Request;
}

/** Writes one change's activity row: `kind`, who and the door, and `metadata`. */
export async function recordSettingsChange(
  audit: PluginAuditApi | undefined,
  kind: string,
  by: SettingsChangeBy,
  metadata: Readonly<Record<string, string | number>>
): Promise<void> {
  await audit?.write({
    kind,
    actorUserId: by.actorUserId,
    ...(by.request === undefined ? {} : { request: by.request }),
    metadata: { ...metadata, via: by.via },
  });
}
