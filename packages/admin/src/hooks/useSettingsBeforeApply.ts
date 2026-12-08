/**
 * The order of a Schema Builder save that both applies fields and writes the settings.
 *
 * The apply is judged with the review workflow the entity stores, beside the fields it applies.
 * While that workflow has fallen back (it is no longer defined, or it cannot attach), the
 * judgement refuses the apply before a settings write that comes after it could replace the
 * workflow. So a save that changes the workflow of such an entity writes the settings first,
 * judged with the new choice, and applies the fields under it. Every other save keeps the usual
 * order: the fields applied, then the settings written once the apply lands.
 *
 * @module hooks/useSettingsBeforeApply
 */
import { useCallback, useRef } from "react";

import { toast } from "@admin/components/ui";
import type { SettingChange } from "@admin/lib/builder/settings-changes";

/** The callbacks a page's settings write answers with, as a mutation's `mutate` takes them. */
export interface SettingsWriteHandlers {
  onSuccess: () => void;
  onError: (error: unknown) => void;
}

export interface UseSettingsBeforeApplyOptions {
  /** Whether the workflow the entity stores fell back at this start. */
  fellBack: boolean;
  /** The settings the save changes. */
  settingChanges: readonly SettingChange[];
  /** The page's settings write, without fields, answering through `handlers` once it settles. */
  write: (handlers: SettingsWriteHandlers) => void;
}

export interface UseSettingsBeforeApplyReturn {
  /**
   * Run before the apply: writes the settings first where the save changes a workflow that fell
   * back, and rejects with the write's error where it is refused, which stops the save there.
   */
  beforeApply: () => Promise<void>;
  /**
   * Run once the apply lands: the settings write the apply does not carry, unless this save made
   * it before the apply. A refused write is told as one, since the schema stands applied.
   */
  afterApply: () => void;
}

export function useSettingsBeforeApply({
  fellBack,
  settingChanges,
  write,
}: UseSettingsBeforeApplyOptions): UseSettingsBeforeApplyReturn {
  // Set by each save's `beforeApply`, so a save after one whose apply failed starts unset.
  const landed = useRef(false);

  const beforeApply = useCallback(async () => {
    landed.current = false;
    if (!fellBack || !settingChanges.some(change => change.key === "workflow"))
      return;
    await new Promise<void>((resolve, reject) =>
      write({ onSuccess: resolve, onError: reject })
    );
    landed.current = true;
  }, [fellBack, settingChanges, write]);

  const afterApply = useCallback(() => {
    if (landed.current) return;
    write({
      onSuccess: () => undefined,
      onError: error => {
        const message = (error as { message?: string } | null)?.message;
        toast.error(
          `Schema applied, but the settings could not be saved${message ? `: ${message}` : ""}.`
        );
      },
    });
  }, [write]);

  return { beforeApply, afterApply };
}
