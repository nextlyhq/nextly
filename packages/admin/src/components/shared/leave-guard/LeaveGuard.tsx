"use client";

/**
 * The leave guard a plugin's own page wears: the admin's unsaved-changes
 * question, asked before a move inside the admin (a sidebar link, Back or
 * Forward) or closing the tab would drop the page's unsaved work, and never
 * while there is none.
 *
 * A plugin page is drawn outside any document editor, so the admin's own
 * guard, which every editor already wears, was out of its reach, and a page
 * could only ask before the tab closed. This hands it that same guard, with
 * its words and its dialog, rather than a second implementation: every page
 * asks in one voice. Inside it, `useLeaveWithoutWarning` lets a move the page
 * has already asked about go unquestioned.
 *
 * @module components/shared/leave-guard/LeaveGuard
 * @experimental
 */
import type { JSX, ReactNode } from "react";

import { UnsavedChangesGuard } from "@admin/components/features/entries/EntryForm/UnsavedChangesGuard";

/** @experimental What a plugin page tells its leave guard. */
export interface LeaveGuardProps {
  /** Whether the page holds work a move away would drop. */
  isDirty: boolean;
  /** Ask nothing while true: a save under way that leaves on its own, say. */
  disabled?: boolean;
  /** Called when the author chose to leave and drop the work. */
  onDiscard?: () => void;
  /** The page. */
  children: ReactNode;
}

/** @experimental Asks before a move away drops a plugin page's unsaved work. */
export function LeaveGuard({
  isDirty,
  disabled = false,
  onDiscard,
  children,
}: LeaveGuardProps): JSX.Element {
  return (
    <UnsavedChangesGuard
      isDirty={isDirty}
      disabled={disabled}
      {...(onDiscard === undefined ? {} : { onDiscard })}
    >
      {children}
    </UnsavedChangesGuard>
  );
}
