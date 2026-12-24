"use client";

import {
  CommandDialog,
  commandDefaultFilter,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
  CommandShortcut,
  ShortcutProvider,
  useShortcuts,
} from "@nextlyhq/ui";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type JSX,
  type RefObject,
} from "react";

import type { PluginUserMenuEntry } from "@admin/components/layout/header/header-visibility";
import { settingsNavAccess } from "@admin/components/layout/sidebar/lib/has-settings-section";
import {
  PluginMenuActionDialog,
  usePluginMenuAction,
} from "@admin/components/layout/sidebar/plugin-user-menu";
import { ROUTES } from "@admin/constants/routes";
import { useAdminSearch } from "@admin/hooks/queries/useAdminSearch";
import {
  recentTargetOf,
  useRecentItems,
  useRecordPick,
} from "@admin/hooks/queries/useRecentItems";
import { useCurrentUserPermissions } from "@admin/hooks/useCurrentUserPermissions";
import { navigateTo } from "@admin/lib/navigation";
import { useDocumentAddress } from "@admin/lib/navigation/useDocumentAddress";

import { EntrySearchResults, isFoundRowValue } from "./EntrySearchResults";
import { openableSettingsHrefs, type PaletteRow } from "./palette-results";
import {
  adminPaletteMounted,
  isPaletteOpen,
  paletteStartingText,
  registerAdminPalette,
  setPaletteOpen,
  subscribePalette,
  takeReturnFocus,
} from "./palette-store";
import {
  RECENTLY_VISITED_IN_PALETTE,
  recentlyVisitedRows,
  recentRowId,
} from "./recently-visited";
import { usePaletteResults } from "./use-palette-results";
import { UserSearchResults } from "./UserSearchResults";

/**
 * The command palette: ⌘K (Ctrl+K off Apple), or the rail's Search button.
 *
 * Typing finds collections, Singles, pages (Settings, Builders, Account
 * settings and the pages plugins add to the menus) and actions ("New <type>",
 * the help links), each only where the reader may open it, and people by
 * name. Picking one opens it where the menus would.
 *
 * @accessibility
 * - Full keyboard navigation (Arrow keys, Enter, Escape, Home, End)
 * - Focus trap while open; focus returns to where it was on close
 *
 * @keyboard-shortcuts
 * - Cmd+K / Ctrl+K: toggle the palette, unless a workspace that owns the keys
 *   is open (the Page Builder's editor has its own)
 * - G then D / U / R / S: go to the dashboard, users, roles, settings; not
 *   on an editing surface (the Page Builder's canvas and panels, a
 *   `role="application"` widget), where they would run inside a word being
 *   typed, as `background` holds G then R. The shortcut manager holds them
 *   back there (`EDITING_SHORTCUT_SCOPE`); nothing here asks.
 */

/**
 * The palette a host app mounts itself, exported for embedding.
 *
 * The admin now mounts its own (`AdminCommandPalette`, from its root), so a
 * host that still mounts this one draws nothing while the admin's is there:
 * one dialog, one answer to ⌘K. Mounted where the admin isn't, it works as it
 * always did.
 *
 * It carries its own shortcut provider because it is routinely rendered
 * OUTSIDE the admin shell, as a sibling of the routed children, where no shell
 * provider is an ancestor and registering a shortcut would throw. Nesting is
 * free: providers share one manager per target.
 */
export function CommandPalette(): JSX.Element | null {
  const adminHasOne = useSyncExternalStore(
    subscribePalette,
    adminPaletteMounted,
    () => false
  );
  if (adminHasOne) return null;
  return (
    <ShortcutProvider>
      <PaletteDialog />
    </ShortcutProvider>
  );
}

/**
 * The admin's own palette, mounted once by its root inside the admin's
 * styling scope, so its dialog is portalled into the admin's portal root and
 * placed by the admin's styles in every host.
 */
export function AdminCommandPalette(): JSX.Element {
  useEffect(() => registerAdminPalette(), []);
  return <PaletteDialog />;
}

/**
 * Below every ordinary layer. The manager orders layers by priority before
 * depth and mount order, so a workspace that binds ⌘K for itself (the Page
 * Builder's editor) always answers it while it is mounted, however the two
 * happen to mount; everywhere else this one does. A modal's hold still sits
 * above it and keeps it shut.
 */
const PALETTE_KEY_PRIORITY = -1;

/**
 * The text the palette's box opens holding: what its opener handed over
 * (`openCommandPalette`), and what is typed there while the palette is on its
 * way joins it. Adjusted during render, so the frame that draws the box
 * already holds it, with the caret after it however much arrived while it
 * opened. Returns the ref the box is given.
 */
function useStartingText(
  open: boolean,
  setSearch: (text: string) => void
): RefObject<HTMLInputElement | null> {
  const startingText = useSyncExternalStore(
    subscribePalette,
    paletteStartingText,
    () => ""
  );
  const [shown, setShown] = useState({ open, startingText });
  const inputRef = useRef<HTMLInputElement>(null);
  if (open !== shown.open || startingText !== shown.startingText) {
    setShown({ open, startingText });
    if (open) setSearch(startingText);
  }
  useEffect(() => {
    const input = inputRef.current;
    if (!open || input === null || startingText === "") return;
    input.setSelectionRange(startingText.length, startingText.length);
  }, [open, startingText]);
  return inputRef;
}

function PaletteDialog(): JSX.Element {
  const open = useSyncExternalStore(
    subscribePalette,
    isPaletteOpen,
    () => false
  );
  const [search, setSearch] = useState("");
  const inputRef = useStartingText(open, setSearch);
  // A plugin's menu item run from here runs as the person's menu runs it, and
  // what it opens is held here, where it outlives the palette closing.
  const pluginAction = usePluginMenuAction();

  const handleOpenChange = useCallback((next: boolean) => {
    setPaletteOpen(next);
    // A clean slate on the next open.
    if (!next) setSearch("");
  }, []);

  /**
   * Closes the palette, then runs what was picked. Re-opened if it throws,
   * so the person can try again.
   */
  const handleSelect = useCallback(
    (run: () => void) => {
      handleOpenChange(false);
      try {
        run();
      } catch (error) {
        console.error("Command execution failed:", error);
        setPaletteOpen(true);
      }
    },
    [handleOpenChange]
  );

  useShortcuts(
    [
      {
        keys: "mod+k",
        description: "Open the command palette",
        run: () => handleOpenChange(!isPaletteOpen()),
        // Reachable from wherever the person is, mid-sentence in a field too.
        whenTyping: true,
      },
    ],
    { name: "command-palette", priority: PALETTE_KEY_PRIORITY }
  );

  // The go-to sequences lead only where the palette's own Settings rows
  // would: a reader who may not open Users, Roles or Settings is not sent to
  // a refusal by two keystrokes.
  const { hasPermission, isSuperAdmin } = useCurrentUserPermissions();
  const mayGoTo = (href: string) =>
    openableSettingsHrefs(settingsNavAccess(hasPermission, isSuperAdmin)).has(
      href
    );

  useShortcuts(
    [
      {
        keys: "g d",
        description: "Go to the dashboard",
        run: () => handleSelect(() => navigateTo(ROUTES.DASHBOARD)),
        when: () => !open,
      },
      {
        keys: "g u",
        description: "Go to users",
        run: () => handleSelect(() => navigateTo(ROUTES.USERS)),
        when: () => !open && mayGoTo(ROUTES.USERS),
      },
      {
        keys: "g r",
        description: "Go to roles",
        run: () => handleSelect(() => navigateTo(ROUTES.SECURITY_ROLES)),
        when: () => !open && mayGoTo(ROUTES.SECURITY_ROLES),
      },
      {
        keys: "g s",
        description: "Go to settings",
        run: () => handleSelect(() => navigateTo(ROUTES.SETTINGS)),
        when: () => !open && mayGoTo(ROUTES.SETTINGS),
      },
    ],
    { name: "command-palette-go-to" }
  );

  return (
    <>
      <CommandDialog
        open={open}
        onOpenChange={handleOpenChange}
        commandProps={{
          // Entries found by title keep the order the server answered: one
          // score for all of them, so none is dropped, the palette's stable
          // sort keeps them in turn, and their group sorts first. Every other
          // row is scored by the palette's own matching.
          filter: (value, search, keywords) =>
            isFoundRowValue(value)
              ? 1
              : commandDefaultFilter(value, search, keywords),
        }}
        // Read after the dialog's name ("Command palette", the kit's default),
        // so a screen reader hears what the palette offers before the field.
        description="Go to a collection, a Single, a page or a person, or run an action, and press Enter to choose it."
        contentProps={{
          // Focus goes to the box with the caret after what it opened holding,
          // so the next key adds to the text typed before it opened rather than
          // replacing it, as a box focused with its text selected would.
          onOpenAutoFocus: event => {
            const input = inputRef.current;
            if (!input) return;
            event.preventDefault();
            input.focus();
            const end = input.value.length;
            input.setSelectionRange(end, end);
          },
          // Focus goes back to what had it when the palette opened (the
          // Search button, a field), not to the top of the page.
          onCloseAutoFocus: event => {
            const back = takeReturnFocus();
            if (!back) return;
            event.preventDefault();
            back.focus();
          },
        }}
      >
        <CommandInput
          ref={inputRef}
          placeholder="Search or jump to…"
          value={search}
          onValueChange={setSearch}
        />
        {/* Drawn only while open, so what it reads is fetched only then. */}
        <PaletteResultsList
          search={search}
          onSelect={handleSelect}
          onPluginAction={item => {
            void pluginAction.run(item);
          }}
        />
      </CommandDialog>
      {/* Outside the palette, which has closed by the time an action opens
        its plugin's component. */}
      <PluginMenuActionDialog
        opened={pluginAction.opened}
        close={pluginAction.close}
      />
    </>
  );
}

function PaletteResultsList({
  search,
  onSelect,
  onPluginAction,
}: {
  search: string;
  onSelect: (run: () => void) => void;
  onPluginAction: (item: PluginUserMenuEntry) => void;
}): JSX.Element {
  const results = usePaletteResults();
  const { hasPermission } = useCurrentUserPermissions();
  // Entries found by title, asked here once: their rows are drawn by
  // `EntrySearchResults`, and while the search is out the list says nothing
  // was found neither on screen nor to a screen reader.
  const found = useAdminSearch(search);
  // The person's recently visited items, for the empty box: read again each
  // time the palette opens (this is drawn only while it is open), so an item
  // deleted or retitled since shows as it is now; drawn only while nothing
  // is typed.
  const recent = useRecentItems({ readOnMount: true });
  const addressOf = useDocumentAddress();
  const recordPick = useRecordPick();
  const recentItems =
    search === ""
      ? (recent.data ?? []).slice(0, RECENTLY_VISITED_IN_PALETTE)
      : [];
  const recentRows = recentlyVisitedRows(
    recentItems,
    addressOf,
    slug =>
      results.collections.find(row => row.id === `collection:${slug}`)?.label
  );
  const pick = (row: PaletteRow) =>
    onSelect(() => {
      // A recently visited item is recorded again as it is opened, whatever
      // it opens in.
      const picked = recentItems.find(item => recentRowId(item) === row.id);
      if (picked !== undefined) recordPick(recentTargetOf(picked));
      if (row.pluginAction) {
        onPluginAction(row.pluginAction);
      } else if (row.external) {
        window.open(row.href, "_blank", "noopener,noreferrer");
      } else {
        // Within the admin, through its router, keeping the loaded app state.
        navigateTo(row.href);
      }
    });
  // Entries found by title are drawn above these, under their own heading
  // (`EntrySearchResults`), once text is typed; recently visited items lead
  // the empty box. The two never show together.
  const groups: { heading: string; rows: PaletteRow[] }[] = [
    { heading: "Recently visited", rows: recentRows },
    { heading: "Collections", rows: results.collections },
    { heading: "Singles", rows: results.singles },
    { heading: "Pages", rows: results.pages },
    { heading: "Actions", rows: results.actions },
  ];
  const drawn = groups.filter(group => group.rows.length > 0);
  const { lists } = results;
  return (
    <>
      <CommandList>
        <PaletteEmptyNotice lists={lists} searching={found.searching} />
        {/* Entries and Singles found by title, first, once text is typed:
          the server's search, as this reader. */}
        {search.trim() !== "" && (
          <EntrySearchResults
            search={search}
            rows={found.rows}
            onSelect={onSelect}
          />
        )}
        {drawn.map((group, index) => (
          <PaletteGroup
            key={group.heading}
            heading={group.heading}
            rows={group.rows}
            separated={index > 0}
            onPick={pick}
          />
        ))}
        {/* People, by name, for a reader who may list them. */}
        {search && hasPermission("read-users") && (
          <>
            <CommandSeparator />
            <UserSearchResults search={search} onSelect={onSelect} />
          </>
        )}
      </CommandList>
      {/* Below the results whatever matched, so what loaded stays in reach. */}
      {lists.failed && (
        <div
          role="status"
          className="flex items-center justify-between gap-3 border-t border-border px-4 py-2 text-sm text-muted-foreground"
        >
          <span>Some collections or Singles could not be loaded.</span>
          <button
            type="button"
            onClick={lists.retry}
            className="min-h-6 rounded-sm px-2 font-medium text-foreground underline underline-offset-2 hover-unified focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
          >
            Retry
          </button>
        </div>
      )}
    </>
  );
}

/**
 * What the list says when nothing matches. Nothing at all while entries are
 * still being searched for the text: it shows, and is said, once that search
 * is answered or has failed. "Nothing matched" only once every collection and
 * Single is in: one still arriving, or on a page that failed, may be the one
 * searched.
 */
function PaletteEmptyNotice({
  lists,
  searching,
}: {
  lists: { complete: boolean; failed: boolean };
  searching: boolean;
}): JSX.Element | null {
  if (searching) return null;
  return (
    <CommandEmpty>
      {lists.failed
        ? "No results among what loaded."
        : lists.complete
          ? "No results found."
          : "Still loading collections and Singles…"}
    </CommandEmpty>
  );
}

function PaletteGroup({
  heading,
  rows,
  separated,
  onPick,
}: {
  heading: string;
  rows: PaletteRow[];
  separated: boolean;
  onPick: (row: PaletteRow) => void;
}): JSX.Element {
  return (
    <>
      {separated && <CommandSeparator />}
      <CommandGroup heading={heading}>
        {rows.map(row => (
          <CommandItem
            key={row.id}
            value={row.value}
            keywords={row.keywords}
            onSelect={() => onPick(row)}
          >
            <span className="truncate">{row.label}</span>
            {row.hint && <CommandShortcut>{row.hint}</CommandShortcut>}
            {row.external && (
              <span className="sr-only">(opens in a new tab)</span>
            )}
          </CommandItem>
        ))}
      </CommandGroup>
    </>
  );
}
