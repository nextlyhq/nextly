"use client";

/**
 * Settings › Background Jobs › System alerts: the site's "Email system
 * alerts" switch, shown only to the people the alerts reach (those holding
 * "Receive system alerts"; super admins by default), who are also the only
 * ones the server lets read or change it.
 *
 * The switch saves at once through its own route. Off stops the emails only:
 * the alerts still reach each holder's Inbox. While
 * `NEXTLY_SYSTEM_ALERT_EMAILS=off` holds the emails off where the site is
 * deployed, it is shown off and cannot be changed, and the line under it
 * names the variable.
 *
 * @module components/features/background-jobs/SystemAlertEmailsSection
 * @experimental
 */

import { FieldShell, Switch } from "@nextlyhq/ui";
import { useId, type JSX } from "react";

// Each from its own module, not the settings index: the index also re-exports
// `SettingsRow`, whose form-field wiring would bring react-hook-form into the
// Background Jobs page, which draws no form.
import { SettingsSection } from "@admin/components/features/settings/SettingsSection";
import { SwitchFieldPending } from "@admin/components/features/settings/SwitchFieldPending";
import { Lock } from "@admin/components/icons";
import { toast } from "@admin/components/ui";
import {
  useSystemAlertEmails,
  useUpdateSystemAlertEmails,
} from "@admin/hooks/queries/useSystemAlertEmails";
import { useCan } from "@admin/hooks/useCan";
import { cn } from "@admin/lib/utils";
import type { SystemAlertEmailsRecord } from "@admin/services/systemAlertEmailsApi";

/** The switch's label. */
const SYSTEM_ALERT_EMAILS_LABEL = "Email system alerts";

/** What the switch does, in plain words, under its label. */
const SYSTEM_ALERT_EMAILS_LINE =
  "On: people with “Receive system alerts” get an hourly summary by email when background work fails. Turn this off on staging or test sites. Alerts still show in the Inbox either way.";

/** The section, for whoever receives system alerts; nothing for anyone else. */
export function SystemAlertEmailsSection(): JSX.Element | null {
  const receives = useCan("receive-system-alerts");
  if (!receives) return null;
  return <SystemAlertEmailsSwitch />;
}

/** The section itself, once the person is known to receive system alerts. */
function SystemAlertEmailsSwitch(): JSX.Element {
  const { data, isError } = useSystemAlertEmails(true);
  const { mutate, isPending: saving, variables } = useUpdateSystemAlertEmails();
  const stateId = useId();
  const whyId = useId();

  function change(enabled: boolean) {
    mutate(
      { enabled },
      {
        onSuccess: () => {
          toast.success(
            enabled
              ? "System alert emails turned on"
              : "System alert emails turned off",
            enabled
              ? undefined
              : { description: "Alerts still show in the Inbox." }
          );
        },
        // The cached read is left as it was, so the switch goes back to the
        // stored value; the toast says why it did not change.
        onError: error => {
          toast.error("System alert emails were not changed", {
            description: error.message,
          });
        },
      }
    );
  }

  return (
    <SettingsSection label="System alerts">
      <FieldShell
        layout="row"
        label={SYSTEM_ALERT_EMAILS_LABEL}
        description={SYSTEM_ALERT_EMAILS_LINE}
      >
        {({ id, describedBy }) =>
          data ? (
            <AlertEmailsControl
              id={id}
              describedBy={describedBy}
              record={data}
              // Shown as asked while the change is on its way.
              shownOn={saving && variables ? variables.enabled : data.setting}
              saving={saving}
              stateId={stateId}
              whyId={whyId}
              onChange={change}
            />
          ) : (
            <SwitchFieldPending
              id={id}
              isError={isError}
              unreadable="This setting could not be read. Reload the page to try again."
              loading="Loading the email setting…"
            />
          )
        }
      </FieldShell>
    </SettingsSection>
  );
}

/** The switch, the words beside it, and the line under it while it is held off. */
function AlertEmailsControl({
  id,
  describedBy,
  record,
  shownOn,
  saving,
  stateId,
  whyId,
  onChange,
}: {
  id: string;
  describedBy: string | undefined;
  record: SystemAlertEmailsRecord;
  shownOn: boolean;
  saving: boolean;
  stateId: string;
  whyId: string;
  onChange: (enabled: boolean) => void;
}): JSX.Element {
  const locked = record.lockedBy !== null;
  // A held switch reads off whatever is stored: no email goes.
  const checked = locked ? false : shownOn;
  const describedByIds = [describedBy, locked ? whyId : stateId]
    .filter(Boolean)
    .join(" ");
  return (
    <div className="grid min-w-0 justify-items-start gap-2">
      <div className="flex min-h-6 items-center gap-2.5">
        <Switch
          id={id}
          checked={checked}
          // Disabled (skipped by Tab) while held off. While a change is
          // saving it stays enabled, so focus is not lost from it, and a
          // second press waits for the first rather than racing it.
          disabled={locked}
          aria-describedby={describedByIds}
          onCheckedChange={enabled => {
            if (!saving) onChange(enabled);
          }}
        />
        {locked ? null : (
          <span
            id={stateId}
            className={cn(
              "text-[13px]",
              checked ? "text-foreground" : "text-muted-foreground"
            )}
          >
            {checked ? "On" : "Off. Alerts still show in the Inbox."}
          </span>
        )}
      </div>
      {record.lockedBy === null ? null : (
        <p
          id={whyId}
          className="flex items-start gap-1.5 text-[12.5px] leading-[18px] text-foreground"
        >
          <Lock
            className="mt-0.5 size-3.5 shrink-0 text-muted-foreground"
            aria-hidden
          />
          <span>
            Off because{" "}
            <code className="font-mono text-xs text-foreground [overflow-wrap:anywhere]">
              {record.lockedBy}=off
            </code>{" "}
            is set where this site is deployed. Alerts still show in the Inbox.
          </span>
        </p>
      )}
    </div>
  );
}
