"use client";

/**
 * The Pages panel's "Header & footer" group: every header & footer set,
 * beside the pages they wrap, each with a small picture of its published
 * header above its footer, its name, and a note saying how many pages show
 * it, with the site default marked and a set's state where it is not plainly
 * published. "+ New header & footer" closes the list.
 *
 * A set's row opens the set in the builder, its own screen, loading it as
 * another page is opened, with a way back to the page it was opened from.
 * "+ New header & footer" asks for a name and a start, then opens the new set
 * there in the same way.
 *
 * A site with one header & footer, its default, sees no list of sets: two
 * rows, "Site header" and "Site footer", each with its own picture and "Used
 * on N pages", each opening the site's header & footer in the builder with
 * that part selected. The list returns once a second exists, and goes again
 * when they are back to one.
 *
 * The open page's choice, while it is not saved, moves the page between the
 * counts at once, and the counts are read again once it is saved.
 *
 * Hidden from an author who may not read sets: the read is refused, and the
 * group is not drawn at all rather than drawn empty.
 *
 * @module admin/editor/header-footer/header-footer-group
 */
import { layoutRelationId, type RegionArea } from "@nextlyhq/blocks-engine";
import {
  headerAndFooterLabel,
  ONE_HEADER_WORDS,
  ReuseMark,
} from "@nextlyhq/builder";
import { GroupToggle, type GroupFolds } from "@nextlyhq/builder/shell";
import { usePluginRoute } from "@nextlyhq/plugin-sdk/admin";
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  toast,
} from "@nextlyhq/ui";
import { MoreHorizontal, Plus } from "lucide-react";
import * as React from "react";

import {
  layoutChoicesPath,
  type LayoutChoice,
  type LayoutChoicesResponse,
} from "../../../layout-choices-contract";
import {
  LAYOUT_COUNTS_ROUTE_PATH,
  type LayoutPageCount,
  type LayoutPageCountsResponse,
} from "../../../layout-counts-contract";
import { countSetPages, type SetCountSite } from "../../../layout-page-counts";
import { defaultLayoutRefusal } from "../../../layout-removal/words";
import {
  PAGE_BUILDER_PLUGIN_NAME,
  SITE_SETTINGS_ROUTE_PATH,
  type SiteSettingsRead,
} from "../../../library-contract";
import { useSetPictures } from "../../header-footer-pictures";
import {
  isOneHeaderSite,
  type StoredLayoutChoice,
} from "../../layout-choice-view";
import { duplicateLayout, renameLayout } from "../../layout-writes-client";
import {
  useMakeDefaultFlow,
  type MakeDefaultAsked,
} from "../../make-default-action";
import {
  countedSetOf,
  dropPageChoiceOf,
  siteRegionName,
  useAskChoicesAgain,
  useRereadOnSetsChanged,
  useUnsavedPageChoice,
  type UnsavedPageChoice,
} from "../../page-layout";
import { useRefreshOnReturn } from "../../refresh-on-return";
import { useRemoveLayout } from "../../RemoveLayoutAction";
import { RenameField } from "../shared/rename-field";

import { NewSetDialog } from "./new-set-dialog";
import { setBuilderAddress } from "./set-address";
import { usedOnWords } from "./set-words";

/** The group's key in the panel's fold memory. */
const HEADER_FOOTER_GROUP = "header-footer";

/** How many pages show a set, said as an author reads it. */
function pagesNote(count: LayoutPageCount | undefined): string {
  if (count === undefined) return "";
  const pages = count.pages;
  if (count.floor) return `At least ${String(pages)} pages`;
  if (pages === 0) return "Not used";
  return pages === 1 ? "1 page" : `${String(pages)} pages`;
}

/**
 * A set's note: the site default named first, how many pages show it, then
 * its state where it is not plainly published.
 */
function setNote(
  set: Pick<LayoutChoice, "id" | "published" | "draftChangesNotLive">,
  defaultLayout: string | null,
  count: LayoutPageCount | undefined
): string {
  const reach = pagesNote(count);
  const parts =
    set.id === defaultLayout
      ? [reach === "" ? "Site default" : `Site default · ${reach}`]
      : reach === ""
        ? []
        : [reach];
  if (!set.published) parts.push("Draft");
  else if (set.draftChangesNotLive) parts.push("Changes not published");
  return parts.join(" · ");
}

/**
 * The counts with the open page moved from the header & footer it is saved
 * with to the one its menu now names, before the Save stores it: the page
 * counted by the server's own rule once as saved and once as chosen, so a
 * draft chosen still counts it for the site default it falls back to.
 *
 * A set the author's list does not hold (one past the list, or one they
 * cannot read) may be published or not, which the rule needs to place the
 * page. The move is made both ways; where they differ the lower is shown,
 * as a floor, so a count is never more than the truth.
 */
function countsWithChoice(
  counts: LayoutPageCountsResponse | undefined,
  unsaved: UnsavedPageChoice | null,
  choices: LayoutChoicesResponse | undefined
): LayoutPageCountsResponse | undefined {
  if (counts === undefined || unsaved === null || choices === undefined) {
    return counts;
  }
  // Where the page was saved as a working draft, the live page the counts
  // read may choose otherwise: nothing is moved rather than guessed.
  if (unsaved.savedIsLive === false) return counts;
  const listed = new Set(choices.items.map(set => set.id));
  const published = choices.items
    .filter(set => set.published)
    .map(set => set.id);
  const unknown = [unsaved.saved, unsaved.chosen]
    .map(choice => layoutRelationId(choice.layout))
    .filter((id): id is string => id !== null && !listed.has(id));
  const sets = [
    ...new Set([...Object.keys(counts), ...choices.items.map(set => set.id)]),
  ];
  // The sets the list does not hold, taken as unpublished, then as published.
  const ways = [published, [...published, ...unknown]].map(ids =>
    movesBy(sets, unsaved, {
      defaultLayout: choices.meta.defaultLayout,
      published: { ids: new Set(ids), complete: true },
    })
  );
  const moved: Record<string, LayoutPageCount> = { ...counts };
  for (const id of sets) {
    const [one = 0, other = 0] = ways.map(way => way.get(id) ?? 0);
    if (one === 0 && other === 0) continue;
    const count = counts[id];
    moved[id] = {
      pages: Math.max(0, (count?.pages ?? 0) + Math.min(one, other)),
      floor: (count?.floor ?? false) || one !== other,
    };
  }
  return moved;
}

/** How far the open page's choice moves each set's count, by the rule. */
function movesBy(
  sets: readonly string[],
  unsaved: UnsavedPageChoice,
  site: SetCountSite
): Map<string, number> {
  const asPage = (choice: StoredLayoutChoice) => ({
    pages: [
      {
        id: "open-page",
        layout: layoutRelationId(choice.layout),
        noHeaderFooter: choice.noHeaderFooter,
      },
    ],
    complete: true,
  });
  const before = countSetPages(sets, asPage(unsaved.saved), site);
  const after = countSetPages(sets, asPage(unsaved.chosen), site);
  return new Map(
    sets.map(id => [id, (after[id]?.pages ?? 0) - (before[id]?.pages ?? 0)])
  );
}

/** The header & footer the open page's unsaved choice moves it to, if any. */
function unsavedTarget(
  unsaved: UnsavedPageChoice | null,
  defaultLayout: string | null
): string | null {
  if (unsaved === null) return null;
  const to = countedSetOf(unsaved.chosen, defaultLayout);
  return to === countedSetOf(unsaved.saved, defaultLayout) ? null : to;
}

/** Whether a failed read was the author being refused the sets. */
function refused(error: unknown): boolean {
  return (error as { status?: unknown } | null)?.status === 403;
}

/**
 * The group's reads: every set with its picture, the pages each is used on,
 * and the open page's choice not saved yet, each asked again when what it
 * shows may have changed.
 */
function useHeaderFooterReads(): {
  choices: ReturnType<typeof usePluginRoute<LayoutChoicesResponse>>;
  counts: ReturnType<typeof usePluginRoute<LayoutPageCountsResponse>>;
  unsaved: UnsavedPageChoice | null;
  afterWrite: () => void;
} {
  const choices = usePluginRoute<LayoutChoicesResponse>({
    plugin: PAGE_BUILDER_PLUGIN_NAME,
    // Every listed set's picture and its changes not published, which only
    // this list asks for, so the page's own menu read stays small.
    path: layoutChoicesPath(null, { pictures: true, drafts: true }),
    // Never served from an earlier answer: a set made, renamed or published
    // in its form's tab is shown when the author comes back (below).
    staleTime: 0,
  });
  const counts = usePluginRoute<LayoutPageCountsResponse>({
    plugin: PAGE_BUILDER_PLUGIN_NAME,
    path: LAYOUT_COUNTS_ROUTE_PATH,
    staleTime: 0,
  });
  // A set's row and "+ New header & footer" open its form in another tab,
  // and the admin asks no read again on focus, so both are asked here.
  const refetchChoices = choices.refetch;
  const refetchCounts = counts.refetch;
  const refresh = React.useCallback(() => {
    refetchChoices();
    refetchCounts();
  }, [refetchChoices, refetchCounts]);
  useRefreshOnReturn(true, refresh);
  // A header & footer made or taken back from the page's own menu.
  useRereadOnSetsChanged(refresh);
  // The open page's choice, not saved yet; once saved, the counts the server
  // gives include it, so they are read again.
  const unsaved = useUnsavedPageChoice();
  const wasUnsaved = React.useRef(false);
  React.useEffect(() => {
    if (wasUnsaved.current && unsaved === null) refetchCounts();
    wasUnsaved.current = unsaved !== null;
  }, [unsaved, refetchCounts]);
  // After a write here, every set choices read is asked again too, the
  // canvas's own among them: a new default, a removed set or a published one
  // changes the header and footer the page being edited is drawn inside.
  const askChoicesAgain = useAskChoicesAgain();
  const afterWrite = React.useCallback(() => {
    refresh();
    askChoicesAgain();
  }, [refresh, askChoicesAgain]);
  return { choices, counts, unsaved, afterWrite };
}

/**
 * The group, folding as the panel's other groups do.
 *
 * @param folds - the panel's fold memory, kept per author
 */
export function HeaderFooterGroup({
  folds,
  currentPageId = null,
  here,
  currentSetId,
}: {
  readonly folds: GroupFolds;
  /** The page being edited, by id, or null where none is saved yet. */
  readonly currentPageId?: string | null;
  /** What the document open here is called, which a set's Back says. */
  readonly here?: string;
  /** The set whose own screen this is, by id, marked as the one open. */
  readonly currentSetId?: string;
}): React.JSX.Element | null {
  const { choices, counts, unsaved, afterWrite } = useHeaderFooterReads();
  const picture = useSetPictures(
    choices.data?.meta.regionDefinitions ?? {},
    choices.data !== undefined
  );
  if (choices.error !== null && refused(choices.error)) return null;

  const items = choices.data?.items ?? [];
  const defaultLayout = choices.data?.meta.defaultLayout ?? null;
  const shownCounts = countsWithChoice(counts.data, unsaved, choices.data);
  const oneHeader = choices.data !== undefined && isOneHeaderSite(choices.data);
  const open = !folds.folded.has(HEADER_FOOTER_GROUP);
  return (
    <section aria-label="Header & footer" className="grid gap-1.5">
      <GroupToggle
        heading="Header & footer"
        count={oneHeader ? ONE_HEADER_PARTS.length : items.length}
        open={open}
        onToggle={() => folds.onFold(HEADER_FOOTER_GROUP, open)}
      />
      {open && oneHeader && choices.data !== undefined ? (
        <OneHeaderRows
          choices={choices.data}
          here={here}
          currentSetId={currentSetId}
          counts={shownCounts}
          picture={picture}
        />
      ) : open ? (
        <GroupBody
          read={choices}
          currentPageId={currentPageId}
          here={here}
          currentSetId={currentSetId}
          counts={shownCounts}
          notSavedYet={unsavedTarget(unsaved, defaultLayout)}
          picture={picture}
          reread={afterWrite}
        />
      ) : null}
    </section>
  );
}

/** The two parts a one-header site shows, in order. */
const ONE_HEADER_PARTS: readonly RegionArea[] = ["header", "footer"];

/** "Used on N pages", or nothing while the pages are still counted. */
function usedOnNote(count: LayoutPageCount | undefined): string {
  return count === undefined ? "" : usedOnWords(count);
}

/**
 * The one-header site's rows: "Site header" and "Site footer", each with its
 * own picture and "Used on N pages", each opening the site's header & footer
 * in the builder with that part selected. No list, no new set, no menu.
 */
function OneHeaderRows({
  choices,
  here,
  currentSetId,
  counts,
  picture,
}: {
  choices: LayoutChoicesResponse;
  here: string | undefined;
  currentSetId: string | undefined;
  counts: LayoutPageCountsResponse | undefined;
  picture: ReturnType<typeof useSetPictures>;
}): React.JSX.Element | null {
  const familyId = React.useId();
  const site = choices.items[0];
  if (site === undefined) return null;
  const { meta } = choices;
  const note = usedOnNote(counts?.[site.id]);
  const open = site.id === currentSetId;
  return (
    <ul aria-label="Header & footer" className="grid gap-0.5">
      {ONE_HEADER_PARTS.map(area => (
        <li
          key={area}
          className={`flex items-center rounded-md hover:bg-[color:var(--nx-builder-hover)]${open ? " bg-[color:var(--nx-builder-hover)]" : ""}`}
        >
          <a
            href={setBuilderAddress(
              meta.layoutsCollection,
              site.id,
              window.location,
              here,
              area
            )}
            {...(open ? { "aria-current": "page" as const } : {})}
            // Linked: said after the row's name, as its mark shows it.
            aria-describedby={`${familyId}-${area}`}
            className="flex min-w-0 flex-1 items-center gap-2.5 px-1.5 py-1 text-sm"
          >
            <SetPicture>
              {picture(site.regions.filter(region => region.area === area))}
            </SetPicture>
            <span className="grid min-w-0">
              <span className="truncate font-medium">
                {siteRegionName(area)}
              </span>
              <span className="truncate text-xs text-muted-foreground">
                {note}
              </span>
            </span>
            <span aria-hidden="true" className="ml-auto mr-1 flex shrink-0">
              <ReuseMark family="linked" id={`${familyId}-${area}`} />
            </span>
          </a>
        </li>
      ))}
    </ul>
  );
}

/** The group's rows, or what stands in for them while they cannot be shown. */
function GroupBody({
  read,
  counts,
  notSavedYet,
  picture,
  reread,
  currentPageId,
  here,
  currentSetId,
}: {
  read: ReturnType<typeof usePluginRoute<LayoutChoicesResponse>>;
  currentPageId: string | null;
  here: string | undefined;
  currentSetId: string | undefined;
  counts: LayoutPageCountsResponse | undefined;
  /** The set the open page's unsaved choice names, said "Not saved yet". */
  notSavedYet: string | null;
  picture: ReturnType<typeof useSetPictures>;
  /** Reads the sets and their counts again, after a write here. */
  reread: () => void;
}): React.JSX.Element | null {
  // The names renamed here, as saved: a published set's rename is saved as a
  // change not yet published, and the list reads the live name, so the row
  // keeps the saved one for as long as the panel is open.
  const [renamed, setRenamed] = React.useState<ReadonlyMap<string, string>>(
    () => new Map()
  );
  // Who may choose the site default, as the Header & footer list asks it.
  const settings = usePluginRoute<SiteSettingsRead>({
    plugin: PAGE_BUILDER_PLUGIN_NAME,
    path: SITE_SETTINGS_ROUTE_PATH,
    staleTime: 0,
  });
  // The list's own Make site default flow, its question included, so both
  // places ask the same and write the same; the panel reads its sets again.
  const makeDefault = useMakeDefaultFlow({ published: reread, made: reread });
  // "+ New header & footer": its dialog, open or not.
  const [creating, setCreating] = React.useState(false);
  if (read.error !== null) {
    return (
      <div className="grid justify-items-start gap-2 text-sm text-muted-foreground">
        <p>Couldn&rsquo;t load the headers & footers.</p>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={read.refetch}
        >
          Retry
        </Button>
      </div>
    );
  }
  if (read.data === undefined) return null;
  const { items, meta } = read.data;
  return (
    <>
      {makeDefault.dialog}
      <ul aria-label="Headers & footers" className="grid gap-0.5">
        {items.map(set => (
          <SetRow
            key={set.id}
            set={set}
            href={setBuilderAddress(
              meta.layoutsCollection,
              set.id,
              window.location,
              here
            )}
            open={set.id === currentSetId}
            note={[
              setNote(set, meta.defaultLayout, counts?.[set.id]),
              ...(set.id === notSavedYet ? [ONE_HEADER_WORDS.notSavedYet] : []),
            ]
              .filter(part => part !== "")
              .join(" · ")}
            picture={picture(set.regions)}
            isDefault={set.id === meta.defaultLayout}
            may={{
              rename: meta.canUpdateAnyLayout ?? meta.canUpdateLayouts,
              duplicate: meta.canCreateLayouts === true,
              makeDefault: settings.data?.mayChooseDefaultLayout === true,
              remove: meta.canDeleteAnyLayout === true,
            }}
            onMakeDefault={makeDefault.start}
            currentPageId={currentPageId}
            shownTitle={renamed.get(set.id) ?? set.title}
            onRenamed={title => {
              setRenamed(current => new Map(current).set(set.id, title));
            }}
            onWritten={reread}
          />
        ))}
        {meta.more ? (
          <li>
            <a
              href={`/admin/collections/${encodeURIComponent(meta.layoutsCollection)}`}
              target="_blank"
              rel="noopener noreferrer"
              className="block rounded-md px-1.5 py-1 text-xs text-muted-foreground underline-offset-4 hover:underline"
            >
              Showing the first {items.length}. See every header & footer
              <span className="sr-only"> (opens in a new tab)</span>
            </a>
          </li>
        ) : null}
        {meta.canCreateLayouts === true ? (
          <li>
            <button
              type="button"
              onClick={() => setCreating(true)}
              className="flex w-full items-center gap-2 rounded-md px-1.5 py-1 text-sm text-muted-foreground hover:bg-[color:var(--nx-builder-hover)] hover:text-[color:var(--nx-builder-text)]"
            >
              <Plus aria-hidden="true" className="size-3.5" />
              New header & footer
            </button>
          </li>
        ) : null}
      </ul>
      <NewSetDialog
        open={creating}
        onOpenChange={setCreating}
        facts={{
          collection: meta.layoutsCollection,
          defaultTitle:
            items.find(item => item.id === meta.defaultLayout)?.title ?? null,
          here,
        }}
      />
    </>
  );
}

/** What a refused write says: core's own words, or a plain fallback. */
function refusalOf(error: unknown): string {
  return error instanceof Error && error.message !== ""
    ? error.message
    : "The header & footer could not be changed. Try again.";
}

/**
 * One set's row: its picture, name and note, opening its form in a new tab,
 * and its ⋯ menu. Rename edits the name in place; each action is offered only
 * to an author with the right it needs.
 */
function SetRow({
  set,
  open,
  currentPageId,
  isDefault,
  onMakeDefault,
  shownTitle,
  href,
  note,
  picture,
  may,
  onRenamed,
  onWritten,
}: {
  set: LayoutChoice;
  /** Whether this set's own screen is the one open. */
  open: boolean;
  /** The page being edited, by id, so a removal that moved it reloads it. */
  currentPageId: string | null;
  /** Whether this set is the site default. */
  isDefault: boolean;
  onMakeDefault: (asked: MakeDefaultAsked) => void;
  /** The name the row shows: the saved one after a rename here. */
  shownTitle: string;
  href: string;
  note: string;
  picture: React.ReactNode;
  may: {
    readonly rename: boolean;
    readonly duplicate: boolean;
    readonly makeDefault: boolean;
    readonly remove: boolean;
  };
  onRenamed: (title: string) => void;
  onWritten: () => void;
}): React.JSX.Element {
  const [renaming, setRenaming] = React.useState(false);
  // The panel's sets and the canvas's choices are read again first, so a
  // reload the author then cancels leaves nothing stale.
  const readAgain = (moved: readonly string[]): void => {
    onWritten();
    if (currentPageId !== null && moved.includes(currentPageId)) {
      window.location.reload();
    }
  };
  // The set's own Remove dialog, as its form opens it; the panel stays.
  const removal = useRemoveLayout({
    entryId: set.id,
    published: set.published,
    // A removal that moved the page being edited onto the site default has
    // changed that page on the server: the editor reads it again (asking
    // first if it holds unsaved work), so it draws the default it now uses.
    leave: (action, moved) => {
      // Deleted: the open page's unsaved choice of it goes back to the
      // site's own, and editing its header in place ends.
      if (action === "delete") dropPageChoiceOf(set.id);
      readAgain(moved);
    },
    // A move stopped part way leaves the pages it moved on the default.
    afterStoppedMove: readAgain,
    closeOnLeave: true,
  });
  const write = (run: () => Promise<unknown>) => {
    void run().then(onWritten, (error: unknown) =>
      toast.error(refusalOf(error))
    );
  };
  const familyId = React.useId();
  return (
    <li
      className={`group flex items-center gap-1 rounded-md hover:bg-[color:var(--nx-builder-hover)]${open ? " bg-[color:var(--nx-builder-hover)]" : ""}`}
    >
      {renaming ? (
        <div className="flex min-w-0 flex-1 items-center gap-2.5 px-1.5 py-1 text-sm">
          <SetPicture>{picture}</SetPicture>
          <RenameField
            title={shownTitle}
            label="Header & footer name"
            onDone={title => {
              setRenaming(false);
              if (title !== null && title !== shownTitle) {
                write(async () => {
                  const saved = await renameLayout(set.id, title);
                  onRenamed(saved.title);
                });
              }
            }}
          />
        </div>
      ) : (
        <a
          href={href}
          {...(open ? { "aria-current": "page" as const } : {})}
          // Linked: said after the row's name, as its mark shows it.
          aria-describedby={familyId}
          className="flex min-w-0 flex-1 items-center gap-2.5 px-1.5 py-1 text-sm"
        >
          <SetPicture>{picture}</SetPicture>
          <span className="grid min-w-0">
            <span className="truncate font-medium">
              {headerAndFooterLabel(shownTitle, isDefault)}
            </span>
            <span className="truncate text-xs text-muted-foreground">
              {note}
            </span>
          </span>
          <span aria-hidden="true" className="ml-auto flex shrink-0">
            <ReuseMark family="linked" id={familyId} />
          </span>
        </a>
      )}
      <SetMenu
        set={set}
        shownTitle={shownTitle}
        href={href}
        isDefault={isDefault}
        may={may}
        onMakeDefault={onMakeDefault}
        onRename={() => setRenaming(true)}
        onDuplicate={() =>
          write(async () => {
            const copy = await duplicateLayout(set.id);
            toast.success(
              `${headerAndFooterLabel(copy.title, false)} was made.`
            );
          })
        }
        onDelete={removal.open}
      />
      {removal.dialog}
    </li>
  );
}

/** A set row's ⋯ menu: each item offered only by the right it needs. */
function SetMenu({
  set,
  shownTitle,
  href,
  isDefault,
  may,
  onMakeDefault,
  onRename,
  onDuplicate,
  onDelete,
}: {
  set: LayoutChoice;
  shownTitle: string;
  href: string;
  isDefault: boolean;
  may: {
    readonly rename: boolean;
    readonly duplicate: boolean;
    readonly makeDefault: boolean;
    readonly remove: boolean;
  };
  onMakeDefault: (asked: MakeDefaultAsked) => void;
  onRename: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
}): React.JSX.Element {
  // Rename starts once the menu has CLOSED, as a page's does: started while
  // it closes, the menu's focus return would end the rename at once.
  const renameAfterClose = React.useRef(false);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={`More for ${headerAndFooterLabel(shownTitle, isDefault)}`}
          className="mr-1 shrink-0 rounded p-0.5 text-muted-foreground opacity-0 focus-visible:opacity-100 group-hover:opacity-100 data-[state=open]:opacity-100"
        >
          <MoreHorizontal aria-hidden="true" className="size-4" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        onCloseAutoFocus={event => {
          if (!renameAfterClose.current) return;
          renameAfterClose.current = false;
          event.preventDefault();
          onRename();
        }}
      >
        <DropdownMenuItem
          onSelect={() => {
            // Another document, loaded afresh: the admin asks first about
            // unsaved work here, as for any page opened from this panel.
            window.location.assign(href);
          }}
        >
          Open
        </DropdownMenuItem>
        {may.makeDefault && !isDefault ? (
          <DropdownMenuItem
            onSelect={() =>
              onMakeDefault({
                id: set.id,
                title: shownTitle,
                published: set.published,
              })
            }
          >
            {set.published
              ? "Make site default"
              : "Publish it, then make default"}
          </DropdownMenuItem>
        ) : null}
        {may.rename ? (
          <DropdownMenuItem
            onSelect={() => {
              renameAfterClose.current = true;
            }}
          >
            Rename
          </DropdownMenuItem>
        ) : null}
        {may.duplicate ? (
          <DropdownMenuItem onSelect={onDuplicate}>Duplicate</DropdownMenuItem>
        ) : null}
        {may.remove ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              variant="destructive"
              onSelect={() => {
                // The default is taken down only once another set is the
                // default: said here, before any check is asked.
                if (isDefault) {
                  toast.error(defaultLayoutRefusal("delete"));
                  return;
                }
                onDelete();
              }}
            >
              Delete…
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** A set's small picture, at the size the panel's rows draw it. */
function SetPicture({
  children,
}: {
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <span
      aria-hidden="true"
      className="h-[30px] w-[46px] shrink-0 overflow-hidden rounded-sm border border-[color:var(--nx-builder-border)]"
    >
      {children}
    </span>
  );
}
