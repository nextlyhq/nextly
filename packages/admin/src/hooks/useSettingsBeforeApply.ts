/**
 * The order of a Schema Builder save that both applies fields and writes the settings.
 *
 * The apply is judged with the settings the entity stores (its review workflow, Status and
 * Version history), beside the fields and translation it applies. While that workflow has fallen
 * back (it is no longer defined, or it cannot attach), the judgement refuses the apply before a
 * settings write that comes after it could change what was judged. So a save of such an entity
 * that changes one of those settings (another workflow, or the switches its drafts need turned
 * back on) writes the settings first, judged as they will stand, and applies the fields after.
 * So does a save that removes the workflow: judged with the stored one, the apply would refuse a
 * field that workflow cannot hold, though the entity saved holds no workflow, and removing one is
 * never refused. Every other save keeps the usual order: the fields applied, then the settings
 * written once the apply lands, so a workflow added or changed is judged with the fields applied.
 * Where the settings written first are refused for the workflow, nothing was written, and the save
 * goes on in the usual order: the fields it changes may be what lets the workflow attach.
 *
 * @module hooks/useSettingsBeforeApply
 */
import { useCallback, useRef } from "react";

import { toast } from "@admin/components/ui";
import {
  apiErrorMessage,
  validationIssues,
} from "@admin/lib/api/parseApiError";
import type { SettingChange } from "@admin/lib/builder/settings-changes";

/**
 * The settings the apply's judgement reads as stored: the workflow, and the Status and Version
 * history (with its retention) its drafts need. Translation is not among them: the apply sends
 * it, and is judged with it.
 */
const JUDGED_AS_STORED: ReadonlySet<SettingChange["key"]> = new Set([
  "workflow",
  "status",
  "versions",
  "versionsMaxPerDoc",
]);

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
  /** The workflow the entity names once the save lands, `null` for none. */
  workflowAfter: string | null | undefined;
  /** Takes the fields as saved, so the page no longer shows them as a change. */
  pinFields: () => void;
  /** The page's settings write, without fields, answering through `handlers` once it settles. */
  write: (handlers: SettingsWriteHandlers) => void;
}

export interface UseSettingsBeforeApplyReturn {
  /**
   * Run before the apply: writes the settings first where the stored workflow fell back and the
   * save changes a setting the apply is judged with as stored, and rejects with the write's error
   * where it is refused, which stops the save there.
   */
  beforeApply: () => Promise<void>;
  /**
   * Run once the apply lands: the fields are pinned as saved, then the settings the apply does not
   * carry are written, unless this save wrote them before it. They go WITHOUT `fields`, so no
   * second migration is generated for a schema already applied. A refused write is told as one,
   * since the schema stands applied. Settles once the write does, landed or refused.
   */
  afterApply: () => Promise<void>;
}

export function useSettingsBeforeApply({
  fellBack,
  settingChanges,
  workflowAfter,
  pinFields,
  write,
}: UseSettingsBeforeApplyOptions): UseSettingsBeforeApplyReturn {
  // Set by each save's `beforeApply`, so a save after one whose apply failed starts unset.
  const landed = useRef(false);

  const beforeApply = useCallback(async () => {
    landed.current = false;
    const removesWorkflow =
      workflowAfter == null &&
      settingChanges.some(change => change.key === "workflow");
    const restoresFallenBack =
      fellBack &&
      settingChanges.some(change => JUDGED_AS_STORED.has(change.key));
    if (!removesWorkflow && !restoresFallenBack) return;
    try {
      await new Promise<void>((resolve, reject) =>
        write({ onSuccess: resolve, onError: reject })
      );
      landed.current = true;
    } catch (error) {
      // Refused for the workflow, the settings wrote nothing: the fields this save changes may be
      // what lets the choice attach (a field the workflow cannot hold, removed), so the save goes
      // on in the usual order, the fields applied and the settings written after. Any other
      // refusal stops the save.
      if (!validationIssues(error).some(issue => issue.path === "workflow"))
        throw error;
    }
  }, [fellBack, settingChanges, workflowAfter, write]);

  const afterApply = useCallback(async () => {
    pinFields();
    if (landed.current) return;
    await new Promise<void>(settled =>
      write({
        onSuccess: settled,
        onError: error => {
          // The server's reasons (a refused workflow's, in `data.errors`) come out in front of
          // the bare "Validation failed" that heads them.
          const message = apiErrorMessage(error, "");
          toast.error(
            `Schema applied, but the settings could not be saved${message ? `: ${message}` : ""}.`
          );
          settled();
        },
      })
    );
  }, [pinFields, write]);

  return { beforeApply, afterApply };
}
