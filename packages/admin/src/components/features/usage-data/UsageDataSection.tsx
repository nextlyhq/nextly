"use client";

/**
 * Settings › General › Usage data: the site's "Share anonymous usage data"
 * switch, its one line on what is sent and "What we collect". Nothing more:
 * the site ID and the last summary sent are not shown in the admin.
 *
 * The switch saves at once through its own route, apart from the page's
 * "Save Changes", which covers the fields above it. While a server variable
 * locks it, it is shown off and cannot be changed, and the line under it
 * names the variable. Someone who may read but not change general settings
 * sees it read-only, with why.
 *
 * @module components/features/usage-data/UsageDataSection
 * @experimental
 */

import { FieldShell, Skeleton, Switch } from "@nextlyhq/ui";
import { useId, type JSX } from "react";

import { SettingsSection } from "@admin/components/features/settings";
import { Lock } from "@admin/components/icons";
import { toast } from "@admin/components/ui";
import {
  useUpdateUsageData,
  useUsageData,
} from "@admin/hooks/queries/useUsageData";
import { useCurrentUserPermissions } from "@admin/hooks/useCurrentUserPermissions";
import { settingsChangesAllowed } from "@admin/lib/permissions/settings-changes";
import { cn } from "@admin/lib/utils";
import type { UsageDataRecord } from "@admin/services/usageDataApi";

import {
  USAGE_DATA_LABEL,
  USAGE_DATA_LINE,
  UsageLockSentence,
  WhatWeCollectLink,
} from "./usage-data-words";
import { USAGE_DATA_ANCHOR, useUsageDataAnchor } from "./useUsageDataAnchor";

/**
 * What turning the switch off says once saved. Turning it on only confirms
 * it, with no word on when a summary goes out: a site sends nothing yet.
 */
const TURNED_OFF = {
  title: "Usage data turned off",
  description: "This site sends nothing from now on.",
} as const;

export function UsageDataSection(): JSX.Element {
  const { data, isError } = useUsageData();
  const { mutate, isPending: saving, variables } = useUpdateUsageData();
  const { hasPermission } = useCurrentUserPermissions();
  const mayChange = settingsChangesAllowed(hasPermission).update;
  const stateId = useId();
  const whyId = useId();
  const anchor = useUsageDataAnchor(data !== undefined);

  function change(enabled: boolean) {
    mutate(
      { enabled },
      {
        onSuccess: () => {
          if (enabled) toast.success("Usage data turned on");
          else
            toast.success(TURNED_OFF.title, {
              description: TURNED_OFF.description,
            });
        },
        // The cached read is left as it was, so the switch goes back to the
        // stored value; the toast says why it did not change.
        onError: error => {
          toast.error("Usage data was not changed", {
            description: error.message,
          });
        },
      }
    );
  }

  return (
    // The anchor `/admin/settings#usage-data` lands on; focusable, so focus
    // can rest on it while the switch cannot take it.
    <div
      id={USAGE_DATA_ANCHOR}
      ref={anchor}
      tabIndex={-1}
      className="scroll-mt-6 outline-none"
    >
      <SettingsSection label="Usage data">
        <FieldShell
          layout="row"
          label={USAGE_DATA_LABEL}
          description={
            <>
              {USAGE_DATA_LINE}{" "}
              <WhatWeCollectLink className="underline-offset-[3px]" />
            </>
          }
        >
          {({ id, describedBy }) =>
            data ? (
              <UsageDataControl
                id={id}
                describedBy={describedBy}
                record={data}
                // Shown as asked while the change is on its way.
                shownOn={saving && variables ? variables.enabled : data.enabled}
                mayChange={mayChange}
                saving={saving}
                stateId={stateId}
                whyId={whyId}
                onChange={change}
              />
            ) : isError ? (
              <p
                id={id}
                className="text-[12.5px] leading-[18px] text-muted-foreground"
              >
                Usage data could not be read. Reload the page to try again.
              </p>
            ) : (
              // Carries the label's id while the switch is on its way, and says
              // it is loading to a screen reader, which skips the skeleton.
              <div id={id} aria-busy="true">
                <span className="sr-only">Loading usage data…</span>
                <Skeleton className="h-6 w-40" />
              </div>
            )
          }
        </FieldShell>
      </SettingsSection>
    </div>
  );
}

/** The switch, the words beside it, and the line under it when it cannot change. */
function UsageDataControl({
  id,
  describedBy,
  record,
  shownOn,
  mayChange,
  saving,
  stateId,
  whyId,
  onChange,
}: {
  id: string;
  describedBy: string | undefined;
  record: UsageDataRecord;
  shownOn: boolean;
  mayChange: boolean;
  saving: boolean;
  stateId: string;
  whyId: string;
  onChange: (enabled: boolean) => void;
}): JSX.Element {
  const locked = record.lockedBy !== null;
  const inactive = locked || !mayChange;
  // A locked switch reads off whatever is stored: the site sends nothing.
  const checked = locked ? false : shownOn;
  const describedByIds = [describedBy, inactive ? whyId : stateId]
    .filter(Boolean)
    .join(" ");
  return (
    <div className="grid min-w-0 justify-items-start gap-2">
      <div className="flex min-h-6 items-center gap-2.5">
        <Switch
          id={id}
          checked={checked}
          // Disabled (skipped by Tab) while locked or read-only. While a
          // change is saving it stays enabled, so focus is not lost from it,
          // and a second press waits for the first rather than racing it.
          disabled={inactive}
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
            {checked ? "On" : "Off. This site sends nothing."}
          </span>
        )}
      </div>
      <WhyUnchangeable
        id={whyId}
        lockedBy={record.lockedBy}
        mayChange={mayChange}
      />
    </div>
  );
}

/**
 * Why the switch cannot be changed here, under it: the server variable locking
 * it, or that the reader may not change general settings. Nothing otherwise.
 */
function WhyUnchangeable({
  id,
  lockedBy,
  mayChange,
}: {
  id: string;
  lockedBy: UsageDataRecord["lockedBy"];
  mayChange: boolean;
}): JSX.Element | null {
  if (lockedBy !== null) {
    return (
      <p
        id={id}
        className="flex items-start gap-1.5 text-[12.5px] leading-[18px] text-foreground"
      >
        <Lock
          className="mt-0.5 size-3.5 shrink-0 text-muted-foreground"
          aria-hidden
        />
        <span>
          <UsageLockSentence lockedBy={lockedBy} />
        </span>
      </p>
    );
  }
  if (mayChange) return null;
  return (
    <p id={id} className="text-[12.5px] leading-[18px] text-muted-foreground">
      Only people who can change general settings can change this.
    </p>
  );
}
