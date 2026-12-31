/**
 * Toolbar Button Component
 *
 * A reusable button with tooltip for the rich text editor toolbar.
 *
 * @module components/entries/fields/special/RichTextToolbar/ToolbarButton
 * @since 1.0.0
 */

import { Button, Tooltip, TooltipContent, TooltipTrigger } from "@nextlyhq/ui";
import type { JSX } from "react";

import { cn } from "@admin/lib/utils";

// ============================================================
// Types
// ============================================================

export interface ToolbarButtonProps {
  onClick: () => void;
  isActive?: boolean;
  disabled?: boolean;
  tooltip: string;
  shortcut?: string;
  children: React.ReactNode;
  className?: string;
  /**
   * Called as the pointer presses the button, before the focus would move: the selection
   * toolbar refuses that press so the text keeps the focus and its selection.
   */
  onMouseDown?: (event: React.MouseEvent<HTMLButtonElement>) => void;
  /** Its place in the tab order, for a toolbar that keeps one stop and moves with the arrows. */
  tabIndex?: number;
}

// ============================================================
// Component
// ============================================================

export function ToolbarButton({
  onClick,
  isActive = false,
  disabled = false,
  tooltip,
  shortcut,
  children,
  className,
  onMouseDown,
  tabIndex,
}: ToolbarButtonProps): JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className={cn(
            "h-8 w-8",
            isActive && "bg-accent text-accent-foreground",
            className
          )}
          onClick={onClick}
          onMouseDown={onMouseDown}
          tabIndex={tabIndex}
          disabled={disabled}
          aria-pressed={isActive}
          // The button shows only an icon, and a tooltip's text names nothing
          // until it opens, so the tooltip's text is also the button's name.
          aria-label={tooltip}
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom" className="flex items-center gap-2">
        <span>{tooltip}</span>
        {shortcut && (
          <kbd className="pointer-events-none inline-flex h-5 select-none items-center gap-1 rounded-sm  border border-border bg-primary/5 px-1.5 font-mono text-xs font-medium text-muted-foreground">
            {shortcut}
          </kbd>
        )}
      </TooltipContent>
    </Tooltip>
  );
}
