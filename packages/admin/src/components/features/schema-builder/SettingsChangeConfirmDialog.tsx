"use client";

/**
 * The review of a save that changes only the entity's settings: each setting
 * it changes, from what to what. No field changes, so nothing is migrated and
 * the dev server does not restart; Save writes the settings.
 */
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@nextlyhq/ui";
import type { JSX } from "react";

import type { SettingChange } from "@admin/lib/builder/settings-changes";

import { BUILDER_KIND_NOUN, type BuilderKind } from "./builder-config";
import {
  FieldGroupCreatesList,
  type FieldGroupCreate,
} from "./FieldGroupCreatesList";
import { SettingChangesList } from "./SettingChangesList";

interface SettingsChangeConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The kind being saved, named in the title. */
  kind: BuilderKind;
  /** The entity's address. */
  entityName: string;
  settingChanges: readonly SettingChange[];
  onConfirm: () => void;
  isApplying: boolean;
  /** The field groups not saved yet that this save creates first, listed before all else. */
  fieldGroupCreates?: readonly FieldGroupCreate[];
}

export function SettingsChangeConfirmDialog({
  open,
  onOpenChange,
  kind,
  entityName,
  settingChanges,
  onConfirm,
  isApplying,
  fieldGroupCreates = [],
}: SettingsChangeConfirmDialogProps): JSX.Element {
  // A save that changes no setting and only creates the field groups its fields use.
  const onlyCreates = settingChanges.length === 0;
  // A workflow change moves review state, which the review says below the settings.
  const changesWorkflow = settingChanges.some(
    change => change.key === "workflow"
  );
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      {/* Held within the viewport: a tall review scrolls between its header and its buttons. */}
      <AlertDialogContent className="max-h-[90dvh] max-w-md grid-rows-[auto_minmax(0,1fr)_auto]">
        <AlertDialogHeader>
          <AlertDialogTitle>
            Save {onlyCreates ? "the" : "the settings of the"}{" "}
            {BUILDER_KIND_NOUN[kind]}{" "}
            <span className="font-mono">{entityName}</span>?
          </AlertDialogTitle>
          <AlertDialogDescription>
            {onlyCreates
              ? "Only these field groups are created. No stored value changes."
              : changesWorkflow
                ? "Only these settings change. No field does; review state changes as below."
                : "Only these settings change. No field or stored value does."}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <div className="min-h-0 space-y-4 overflow-y-auto">
          <FieldGroupCreatesList groups={fieldGroupCreates} />
          <SettingChangesList changes={settingChanges} />
        </div>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={isApplying}>Cancel</AlertDialogCancel>
          <AlertDialogAction onClick={onConfirm} disabled={isApplying}>
            {isApplying ? "Saving..." : "Save"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
