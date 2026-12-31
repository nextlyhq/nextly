"use client";

/**
 * The Search button that opens the command palette, at the top of the rail
 * under the logo, for the people who never press ⌘K. On a phone the menu
 * drawer draws the whole rail, so the same button sits at the drawer's top.
 *
 * @module components/shared/command-palette/PaletteSearchButton
 */

import { detectApplePlatform } from "@nextlyhq/ui";
import { useRef, useSyncExternalStore, type JSX } from "react";

import { Search, type LucideIcon } from "@admin/components/icons";
import { RailEntry } from "@admin/components/layout/sidebar/RailColumn";

import { openCommandPalette } from "./palette-store";

/**
 * The Search button's name: what it does, and the key that opens the palette
 * where the person is, as the palette's own binding reads `mod+k`: ⌘K on an
 * Apple machine, Ctrl+K on the others, which have no ⌘ key.
 */
function searchButtonLabel(apple: boolean): string {
  return apple ? "Search (⌘K)" : "Search (Ctrl+K)";
}

/**
 * The icon the rail's Search entry draws. Named so the sidebar's icon test
 * holds it apart from every other rail item: a second magnifier on the rail
 * reads as a second way into search.
 */
export const RAIL_SEARCH_ICON: LucideIcon = Search;

/** The platform never changes while the page is open. */
const subscribeNever = () => () => {};
const appleSnapshot = () => detectApplePlatform();
// A server render can't know the platform; the first client render corrects it.
const appleOnServer = () => true;

/** Whether the page runs on an Apple machine, for every place that asks. */
export function useApplePlatform(): boolean {
  return useSyncExternalStore(subscribeNever, appleSnapshot, appleOnServer);
}

/**
 * The rail's Search entry, drawn as every rail entry is. Focus returns to it
 * when the palette closes, named outright rather than read from what had
 * focus: a click on Safari or Firefox on macOS leaves focus on the page.
 */
export function RailSearchButton(): JSX.Element {
  // The entry gives its select no element, so a layout-free wrapper finds it.
  const wrapper = useRef<HTMLSpanElement>(null);
  const apple = useApplePlatform();
  return (
    <span ref={wrapper} className="contents">
      <RailEntry
        label={searchButtonLabel(apple)}
        icon={RAIL_SEARCH_ICON}
        // A button, not a link: it opens the palette and goes nowhere.
        href=""
        asLink={false}
        selected={false}
        onSelect={() =>
          openCommandPalette(
            wrapper.current?.querySelector<HTMLElement>("button") ?? null
          )
        }
      />
    </span>
  );
}
