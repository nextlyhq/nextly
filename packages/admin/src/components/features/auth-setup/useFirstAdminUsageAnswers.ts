/**
 * What the first-admin screen asks about usage data, and what it sends of it
 * with the account: the "Share anonymous usage data" switch and the "How did
 * you hear about Nextly?" question it governs.
 *
 * @module components/features/auth-setup/useFirstAdminUsageAnswers
 */

import { useState } from "react";

import { useSetupStatus } from "@admin/hooks/useSetupStatus";
import type { UsageDataLock } from "@admin/lib/auth/setup-status";

import type { HeardFromAnswer } from "./HowDidYouHear";

export interface FirstAdminUsageAnswers {
  shareUsageData: boolean;
  /** The server variable locking the switch off, or null. */
  usageLockedBy: UsageDataLock | null;
  onUsageChoice: (checked: boolean) => void;
  /** Whether "How did you hear about Nextly?" is shown. */
  askHeardFrom: boolean;
  heardFrom: HeardFromAnswer | null;
  setHeardFrom: (answer: HeardFromAnswer | null) => void;
  /** The setup request's usage-data fields. */
  requestFields: () => {
    shareUsageData?: boolean;
    heardFrom?: HeardFromAnswer | "skipped";
  };
}

export function useFirstAdminUsageAnswers(): FirstAdminUsageAnswers {
  // Where the usage-data switch starts (unticked where the installer wrote
  // the person's "no") and what locks it, from the same setup-status answer
  // the token field waits for. The person's own choice, once they make one,
  // is held apart from that start, so a late answer never overrides it.
  const usageStart = useSetupStatus()?.usageData;
  const [usageChoice, setUsageChoice] = useState<boolean | undefined>(
    undefined
  );
  const usageLockedBy = usageStart?.lockedBy ?? null;
  const shareUsageData = usageChoice ?? usageStart?.startsOn ?? true;
  // "How did you hear about Nextly?" is asked only while usage data is
  // shared and the switch is free, as its answer goes only with the
  // first-admin usage event. Turning sharing off drops the answer.
  const askHeardFrom = usageLockedBy === null && shareUsageData;
  const [heardFrom, setHeardFrom] = useState<HeardFromAnswer | null>(null);

  return {
    shareUsageData,
    usageLockedBy,
    onUsageChoice: checked => {
      setUsageChoice(checked);
      if (!checked) setHeardFrom(null);
    },
    askHeardFrom,
    heardFrom,
    setHeardFrom,
    requestFields: () => ({
      // No choice while a server variable locks the switch: the screen
      // could not change it, and the server stores where it starts.
      ...(usageLockedBy === null ? { shareUsageData } : {}),
      // Asked and left empty is "skipped"; never asked sends nothing, and
      // the server records that as not asked.
      ...(askHeardFrom ? { heardFrom: heardFrom ?? "skipped" } : {}),
    }),
  };
}
