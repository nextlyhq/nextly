"use client";

import { DropdownMenuItem } from "@nextlyhq/ui";
import { useId, useRef, type KeyboardEvent, type ReactElement } from "react";

import { Laptop, Moon, Sun } from "@admin/components/icons";
import { useTheme } from "@admin/context/providers/ThemeProvider";
import { cn } from "@admin/lib/utils";

const OPTIONS = [
  { value: "light" as const, label: "Light", icon: Sun },
  { value: "dark" as const, label: "Dark", icon: Moon },
  { value: "system" as const, label: "System", icon: Laptop },
];

/**
 * Left and Right move between the three buttons, wrapping at either end, so
 * the row reads as one group; Up and Down stay the menu's own and walk every
 * row, these buttons included.
 */
function moveWithinRow(
  event: KeyboardEvent<HTMLDivElement>,
  row: HTMLDivElement | null
): void {
  if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
  const buttons = Array.from(
    row?.querySelectorAll<HTMLElement>('[role="menuitemradio"]') ?? []
  );
  const at = buttons.indexOf(document.activeElement as HTMLElement);
  if (at === -1) return;
  event.preventDefault();
  // Kept from the menu, which would otherwise read Left or Right as leaving
  // a submenu.
  event.stopPropagation();
  const step = event.key === "ArrowRight" ? 1 : -1;
  buttons[(at + step + buttons.length) % buttons.length]?.focus();
}

/**
 * The admin's appearance (light, dark or the device's), as one row of the
 * person's menu: its name, and three small buttons with the current one
 * marked. Each is a menu radio item, so the choice is announced as checked,
 * and picking one applies and saves it at once through the admin's theme
 * provider while the menu stays open to show it.
 */
export function ThemeChoice(): ReactElement {
  const { theme, setTheme } = useTheme();
  const labelId = useId();
  const row = useRef<HTMLDivElement>(null);
  return (
    <div className="flex items-center justify-between gap-3 px-3 py-1.5">
      <span id={labelId} className="text-sm text-muted-foreground">
        Theme
      </span>
      <div
        ref={row}
        role="group"
        aria-labelledby={labelId}
        className="flex rounded-md border border-border p-0.5"
        onKeyDown={event => moveWithinRow(event, row.current)}
      >
        {OPTIONS.map(({ value, label, icon: Icon }) => {
          const chosen = theme === value;
          return (
            <DropdownMenuItem
              key={value}
              role="menuitemradio"
              aria-checked={chosen}
              aria-label={label}
              title={label}
              // Its words, which the icon alone lacks, so typing a letter in
              // the menu reaches it as it reaches every other row.
              textValue={label}
              // Kept open: the person sees the theme change under the menu.
              onSelect={event => {
                event.preventDefault();
                setTheme(value);
              }}
              // The chosen one keeps its fill and an outline while focused,
              // so the current theme reads apart from the focused one in
              // both schemes, and not by colour alone.
              className={cn(
                "flex h-7 w-8 cursor-pointer items-center justify-center rounded-sm p-0 text-muted-foreground",
                chosen &&
                  "bg-accent text-foreground ring-1 ring-inset ring-ring data-[highlighted]:bg-accent"
              )}
            >
              <Icon className="h-4 w-4" aria-hidden="true" />
            </DropdownMenuItem>
          );
        })}
      </div>
    </div>
  );
}
