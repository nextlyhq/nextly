"use client";

/**
 * The first-admin screen's "Share anonymous usage data" switch, under the
 * account fields: the switch, its label, the line on what is sent with "What
 * we collect", and, while a server variable locks it, the sentence naming
 * the variable. Controlled, so the screen holds the choice it sends with the
 * account, and so a question shown only while sharing is on can follow it:
 * `children`, drawn under the switch inside the same block.
 *
 * @module components/features/auth-setup/UsageDataSwitch
 */

import { Switch } from "@nextlyhq/ui";
import { useId, type JSX, type ReactNode } from "react";

import {
  USAGE_DATA_LABEL,
  USAGE_DATA_LINE,
  UsageLockSentence,
  WhatWeCollectLink,
} from "@admin/components/features/usage-data";
import type { UsageDataLock } from "@admin/lib/auth/setup-status";

export function UsageDataSwitch({
  checked,
  lockedBy,
  onCheckedChange,
  children,
}: {
  checked: boolean;
  /** The server variable locking the switch off, or null. */
  lockedBy: UsageDataLock | null;
  onCheckedChange: (checked: boolean) => void;
  /** What follows the switch in its block, such as a question it governs. */
  children?: ReactNode;
}): JSX.Element {
  const id = useId();
  const lineId = useId();
  const lockId = useId();
  return (
    // `data-slot` names the block for checks scoped to it, such as an
    // accessibility scan of the switch alone.
    <div
      data-slot="usage-data-switch"
      className="grid gap-5 border-t border-border pt-6"
    >
      <div className="flex items-start gap-3">
        <Switch
          id={id}
          // A locked switch reads off and cannot be changed (skipped by Tab);
          // the sentence under the line says why.
          checked={lockedBy === null ? checked : false}
          disabled={lockedBy !== null}
          onCheckedChange={onCheckedChange}
          aria-describedby={lockedBy === null ? lineId : `${lineId} ${lockId}`}
          className="-mt-px"
        />
        <div className="grid min-w-0 gap-1.5">
          <label
            htmlFor={id}
            className="cursor-pointer text-sm font-medium leading-[18px] text-foreground"
          >
            {USAGE_DATA_LABEL}
          </label>
          <p
            id={lineId}
            className="text-[12.5px] leading-[18px] text-muted-foreground"
          >
            {USAGE_DATA_LINE} You can turn this off in Settings.{" "}
            <WhatWeCollectLink className="underline-offset-4" />
          </p>
          {lockedBy === null ? null : (
            <p
              id={lockId}
              className="text-[12.5px] leading-[18px] text-muted-foreground"
            >
              <UsageLockSentence lockedBy={lockedBy} />
            </p>
          )}
        </div>
      </div>
      {children}
    </div>
  );
}
