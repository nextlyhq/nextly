"use client";

/**
 * The drawer a list of fields opens a field's settings in, placed by
 * `fieldDrawerPlacement`: docked at the right edge from under the admin's top
 * bar to the window's bottom edge; over the list, 480 px or the window less a
 * strip of the list; or the whole screen on a phone, closed by its back
 * control. It holds whatever panel it is given, which scrolls its own body.
 *
 * @module components/field-ui/field-settings-drawer/FieldSettingsDrawer
 */
import {
  Button,
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetTitle,
} from "@nextlyhq/ui";
import type { JSX, ReactNode } from "react";

import { ArrowLeft } from "@admin/components/icons";

import { FIELD_DRAWER_WIDTH_PX, type FieldDrawerPlacement } from "./placement";

export interface FieldSettingsDrawerProps {
  placement: FieldDrawerPlacement;
  /** The field's name for screen readers: "Settings of the {title} field." */
  fieldTitle: string;
  onClose: () => void;
  /** Above the panel: where a read-only field is defined, say. */
  notice?: ReactNode;
  /** What the sheet's footer says of how changes are kept. */
  footerNote?: string;
  /** The settings panel. */
  children: ReactNode;
}

export function FieldSettingsDrawer({
  placement,
  fieldTitle,
  onClose,
  notice,
  footerNote = "Each change is kept as you make it.",
  children,
}: FieldSettingsDrawerProps): JSX.Element {
  if (placement === "docked") {
    return (
      // From under the admin's top bar to the window's bottom edge, whatever
      // the open tab holds; the panel scrolls its own body.
      <aside
        aria-label="Field settings"
        className="sticky top-0 flex h-[var(--editor-scrollport,calc(100vh-var(--admin-bar-height)))] shrink-0 flex-col border-l border-border bg-background"
        style={{ width: FIELD_DRAWER_WIDTH_PX }}
      >
        {notice}
        <div className="flex min-h-0 flex-1 flex-col">{children}</div>
        {/* Docked too, the drawer says how its changes are kept. */}
        <p className="border-t border-border px-4 py-2 text-xs text-muted-foreground">
          {footerNote}
        </p>
      </aside>
    );
  }
  return (
    <Sheet open onOpenChange={open => !open && onClose()}>
      <SheetContent
        side="right"
        // Over the list: 480px, or the window less 48px, so a strip of the
        // list stays in sight. On a phone: the whole screen. The sheet's own
        // cap is lifted in its sm variant group, where it is set.
        className="flex w-full flex-col p-0 sm:max-w-none [&>button]:hidden"
        style={
          placement === "over"
            ? { width: `min(${FIELD_DRAWER_WIDTH_PX}px, calc(100vw - 3rem))` }
            : undefined
        }
      >
        <SheetTitle className="sr-only">Field settings</SheetTitle>
        <SheetDescription className="sr-only">
          {`Settings of the ${fieldTitle} field.`}
        </SheetDescription>
        {placement === "sheet" && (
          <div className="border-b border-border px-2 py-2">
            <Button type="button" variant="ghost" size="sm" onClick={onClose}>
              <ArrowLeft className="h-4 w-4" aria-hidden="true" />
              Back to fields
            </Button>
          </div>
        )}
        {notice}
        <div className="flex min-h-0 flex-1 flex-col">{children}</div>
        {/* Within thumb reach on a phone, and saying how changes are kept. */}
        <SheetFooter className="items-center gap-2 border-t border-border p-4 sm:justify-between">
          <p className="text-xs text-muted-foreground">{footerNote}</p>
          {/* A phone's sheet closes by its back control, above. */}
          {placement === "over" && (
            <Button type="button" variant="outline" onClick={onClose}>
              Close
            </Button>
          )}
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}
