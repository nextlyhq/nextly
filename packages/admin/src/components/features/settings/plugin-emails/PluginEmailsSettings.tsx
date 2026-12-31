"use client";

/**
 * Settings › Plugin emails: every email a plugin on this site may send its
 * owners, one card per plugin, each email with what happens, why owners must
 * know, how many may go in a day, and a switch that turns it off or back on
 * at once, for every owner. Owners alone reach it: its route and the server's
 * both refuse anyone else.
 *
 * @module components/features/settings/plugin-emails/PluginEmailsSettings
 */
import { Button, FormSection, Switch } from "@nextlyhq/ui";
import { useId, type JSX } from "react";

import { toast } from "@admin/components/ui/toaster";
import {
  usePluginSuperAdminEmails,
  useSetPluginSuperAdminEmail,
} from "@admin/hooks/queries/usePluginSuperAdminEmails";
import { useCurrentUserPermissions } from "@admin/hooks/useCurrentUserPermissions";
import type { PluginSuperAdminEmailSetting } from "@admin/services/pluginSuperAdminEmailsApi";

/** The page's words, kept together so the page and its tests read one copy. */
export const PLUGIN_EMAILS_WORDS = {
  intro:
    "Plugins can email the site's owners about events they declare. Each email goes only to owners, only on production, and is listed in the Activity log. Turning one off turns it off for every owner.",
  empty: "No plugin on this site emails its owners.",
  loading: "Loading…",
  loadFailed: "The plugin emails could not be loaded.",
  retry: "Try again",
  turnedOn: "Turned on",
  turnedOff: "Turned off",
  notSaved: "Not saved.",
  switchName: (label: string) => `Send: ${label}`,
  perDay: (count: number) => `Up to ${count} a day`,
} as const;

/** One plugin's emails, in the order the server lists them. */
interface PluginEmails {
  plugin: string;
  pluginLabel: string;
  emails: PluginSuperAdminEmailSetting[];
}

/** The list grouped by plugin, plugins in the order they first appear. */
function byPlugin(
  rows: readonly PluginSuperAdminEmailSetting[]
): PluginEmails[] {
  const groups = new Map<string, PluginEmails>();
  for (const row of rows) {
    const group = groups.get(row.plugin) ?? {
      plugin: row.plugin,
      pluginLabel: row.pluginLabel,
      emails: [],
    };
    group.emails.push(row);
    groups.set(row.plugin, group);
  }
  return [...groups.values()];
}

export function PluginEmailsSettings(): JSX.Element {
  const { isSuperAdmin } = useCurrentUserPermissions();
  const list = usePluginSuperAdminEmails(isSuperAdmin);

  if (list.data === undefined) {
    return list.isError ? (
      <div role="alert" className="flex flex-col items-start gap-3">
        <p className="text-sm text-destructive">
          {PLUGIN_EMAILS_WORDS.loadFailed}
        </p>
        <Button
          type="button"
          variant="outline"
          onClick={() => void list.refetch()}
        >
          {PLUGIN_EMAILS_WORDS.retry}
        </Button>
      </div>
    ) : (
      <p role="status" className="text-sm text-muted-foreground">
        {PLUGIN_EMAILS_WORDS.loading}
      </p>
    );
  }

  if (list.data.length === 0) {
    return (
      <p className="rounded-lg border border-dashed border-border px-4 py-8 text-center text-sm text-muted-foreground">
        {PLUGIN_EMAILS_WORDS.empty}
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-8">
      {byPlugin(list.data).map(group => (
        <FormSection
          key={group.plugin}
          label={group.pluginLabel}
          // The package name, which the plugin cannot change, always: the
          // label above it is drawn in capitals, so even a label that is the
          // package name does not show it as it is spelt.
          description={
            <code className="break-all font-mono text-xs">{group.plugin}</code>
          }
        >
          {group.emails.map(email => (
            <PluginEmailRow key={email.event} email={email} />
          ))}
        </FormSection>
      ))}
    </div>
  );
}

/**
 * One email: its words on the left, its switch on the right. The switch shows
 * the change being saved at once and takes the server's answer when it
 * arrives; a change that failed goes back, saying why under the row.
 */
function PluginEmailRow({
  email,
}: {
  email: PluginSuperAdminEmailSetting;
}): JSX.Element {
  const set = useSetPluginSuperAdminEmail();
  const saving = set.isPending;
  const shown = saving ? set.variables.enabled : email.enabled;
  const name = PLUGIN_EMAILS_WORDS.switchName(email.label);
  // One id per row from React, not built from the plugin and event names:
  // "@acme/a" with "b-c" and "@acme/a-b" with "c" would join into one, and
  // one switch would then be described by another row's reason.
  const errorId = useId();

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-start justify-between gap-4">
        <div className="flex min-w-0 flex-col gap-1">
          <p className="break-words text-sm font-semibold text-foreground">
            {email.label}
          </p>
          <p className="break-words text-sm text-muted-foreground">
            {email.why}
          </p>
          <p className="text-xs text-muted-foreground">
            {PLUGIN_EMAILS_WORDS.perDay(email.perDay)}
          </p>
        </div>
        <Switch
          checked={shown}
          aria-label={name}
          // Unavailable rather than disabled while its change saves, so the
          // switch just pressed keeps keyboard focus.
          aria-disabled={saving}
          aria-describedby={set.isError ? errorId : undefined}
          className="mt-0.5 shrink-0 aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
          onCheckedChange={enabled => {
            if (saving) return;
            set.mutate(
              { plugin: email.plugin, event: email.event, enabled },
              {
                onSuccess: item =>
                  toast.success(
                    item.enabled
                      ? PLUGIN_EMAILS_WORDS.turnedOn
                      : PLUGIN_EMAILS_WORDS.turnedOff,
                    { description: item.label }
                  ),
              }
            );
          }}
        />
      </div>
      {set.isError ? (
        <p id={errorId} role="alert" className="text-xs text-destructive">
          {PLUGIN_EMAILS_WORDS.notSaved}{" "}
          {set.error.message || "Try again in a moment."}
        </p>
      ) : null}
    </div>
  );
}
