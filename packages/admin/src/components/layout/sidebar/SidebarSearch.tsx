import { Input } from "@nextlyhq/ui";
import type { JSX, KeyboardEvent } from "react";

import { Search } from "@admin/components/icons";
import { openCommandPalette } from "@admin/components/shared/command-palette/palette-store";
import { useApplePlatform } from "@admin/components/shared/command-palette/PaletteSearchButton";

interface SidebarSearchProps {
  placeholder: string;
  value: string;
  onChange: (value: string) => void;
  /** Drawn but not usable, as while the panel is drawn from memory. */
  disabled?: boolean;
  /**
   * The field's accessible name. A placeholder is no label: it goes as soon
   * as the reader types, so the field is named by this, else the placeholder.
   */
  label?: string;
}

export function SidebarSearch({
  placeholder,
  value,
  onChange,
  disabled,
  label,
}: SidebarSearchProps): JSX.Element {
  return (
    <div className="px-2 pb-2">
      <div className="relative">
        {/* Centred rather than offset from the top. A fixed `top-2.5` centres a
            16px icon in a 36px control and nowhere else, so it was a second
            copy of the height decision that no longer moves with the token. */}
        <Search
          aria-hidden="true"
          className="absolute left-2.5 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground"
        />
        <Input
          // The sidebar is a denser surface than a page, so its search takes
          // the small step of the control scale. Named rather than written as
          // `h-9`: that literal happened to equal the small step and stopped
          // tracking it, which is how a control drifts away from the token
          // while still looking correct.
          size="sm"
          placeholder={placeholder}
          aria-label={label ?? placeholder}
          value={value}
          disabled={disabled}
          onChange={e => onChange(e.target.value)}
          className="pl-9 bg-background border-input text-xs"
        />
      </div>
    </div>
  );
}

/**
 * The shortcut that opens the command palette, as the Content panel's box
 * shows it in its key cap: ⌘K on an Apple machine, Ctrl K on the others,
 * which have no ⌘ key. The rail's Search button names it in words instead
 * ("Search (Ctrl+K)"); the two read differently by design.
 */
export function paletteShortcut(apple: boolean): string {
  return apple ? "⌘K" : "Ctrl K";
}

/** Whether a key held with these modifiers is a shortcut rather than text. */
function isShortcut(event: KeyboardEvent, apple: boolean): boolean {
  // ⌘ held, or Ctrl held alone. Ctrl and Alt together is AltGr, and Option
  // alone on a Mac, both of which type letters ("ą", "é"), so those are text.
  if (event.metaKey || (event.ctrlKey && !event.altKey)) return true;
  // Off Apple, Alt held alone opens the browser's menus and access keys, so
  // it is a shortcut there; Option alone on a Mac types.
  return event.altKey && !event.ctrlKey && !apple;
}

/**
 * Whether a key pressed on the box types text the palette should hold: one
 * character, counted by code point, so a letter outside the basic plane (an
 * emoji, a historic script) is text too; a named key (Tab, ArrowDown) is not.
 * Space and Enter open the palette through the click they make.
 */
function typesText(event: KeyboardEvent, apple: boolean): boolean {
  if (isShortcut(event, apple)) return false;
  return [...event.key].length === 1 && event.key !== " ";
}

/**
 * The Content panel's one search: a box reading "Search or jump to…" that is
 * the command palette's way in, and never filters the panel. A click, Enter or
 * Space opens the palette; so does typing, the palette then holding what was
 * typed. Taking focus alone opens nothing: a person moving through the panel
 * by Tab passes it, and focus coming back to it as the palette closes does not
 * open the palette again.
 */
export function PaletteSearchBox({
  disabled,
}: {
  /** Drawn but not usable, as while the panel is drawn from memory. */
  disabled?: boolean;
}): JSX.Element {
  const apple = useApplePlatform();
  const shortcut = paletteShortcut(apple);
  const typeInto = (event: KeyboardEvent<HTMLButtonElement>) => {
    // An input method composing text (Japanese, Chinese, Korean and others)
    // reports its keys as "Process", and a button cannot hold a composition:
    // the palette opens empty, and the composition carries on in its box.
    if (event.key === "Process" || event.nativeEvent.isComposing) {
      openCommandPalette(event.currentTarget);
      return;
    }
    if (!typesText(event, apple)) return;
    event.preventDefault();
    openCommandPalette(event.currentTarget, event.key);
  };
  return (
    <div className="px-2 pb-2">
      <button
        type="button"
        disabled={disabled}
        aria-keyshortcuts={apple ? "Meta+K" : "Control+K"}
        onClick={event => openCommandPalette(event.currentTarget)}
        onKeyDown={typeInto}
        // Drawn as the small search field it stands in for, at the control
        // scale's small step, so the panel's top is where it always was.
        className="flex h-[var(--nx-control-height-md)] w-full min-w-0 items-center gap-2 rounded-md border border-input bg-background px-2.5 text-xs text-muted-foreground outline-none transition-colors hover:bg-accent focus-visible:border-primary disabled:pointer-events-none disabled:opacity-50"
      >
        <Search aria-hidden="true" className="h-4 w-4 shrink-0" />
        <span className="min-w-0 flex-1 truncate text-left">
          Search or jump to…
        </span>
        <kbd className="shrink-0 rounded border border-border px-1 font-sans text-xs text-muted-foreground">
          {shortcut}
        </kbd>
      </button>
    </div>
  );
}
