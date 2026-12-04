"use client";

/**
 * The page's Layout: one picker writing the two stored values together, and
 * the regions the editor draws around the page.
 *
 * A page stores its Layout as a reference (`layout`) and a switch
 * (`noHeaderFooter`), both hidden from the form: an author makes ONE choice,
 * "Site default", a named Layout, or "No header or footer", and this writes
 * both. The same picker sits in the editor's Settings and on the entry form's
 * Page Builder card, so the choice reads the same wherever it is made.
 *
 * @module admin/page-layout
 */
import {
  layoutRelationId,
  regionDocument,
  type BlockDocument,
  type RegionArea,
} from "@nextlyhq/blocks-engine";
import {
  headerAndFooterLabel,
  ownHeaderDeleteUnfinished,
  ownHeaderKeptInUse,
  ownHeaderKeptUnchecked,
  ownHeaderMade,
} from "@nextlyhq/builder";
import type { CanvasRegion, LayersRegionRow } from "@nextlyhq/builder/shell";
import {
  useDocumentIdentity,
  useDocumentLocale,
  useDocumentStatus,
  usePluginRoute,
} from "@nextlyhq/plugin-sdk/admin";
import { Button, Label, toast } from "@nextlyhq/ui";
import { useQueryClient } from "@tanstack/react-query";
import {
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type JSX,
} from "react";
import {
  useController,
  useFormContext,
  useFormState,
  useWatch,
  type Control,
  type FieldValues,
  type Path,
} from "react-hook-form";

import {
  LAYOUT_CHOICES_ROUTE_PATH,
  layoutChoicesPath,
  PAGE_COLLECTION_ROUTE_PATH,
  type LayoutChoicesResponse,
  type PageCollectionResponse,
} from "../layout-choices-contract";
import type { MadeOwnHeader } from "../layout-writes-contract";
import { PAGE_BUILDER_PLUGIN_NAME } from "../library-contract";

import { useBuilderRoute } from "./builder-route-read";
import { askComponentFactsAgain } from "./component-facts-client";
import { ManageSetsContext } from "./editor/header-footer/manage-sets";
import {
  askToEditRegion,
  askToEndRegionEditing,
  forgetRegionEditAsk,
  isEditingRegionOf,
} from "./editor/header-footer/region-edit-asks";
import { useHeaderFooterInCode } from "./header-footer-in-code";
import { HeaderFooterMenu, type MenuSearch } from "./header-footer-menu";
import { useSetPictures } from "./header-footer-pictures";
import {
  layoutPickerView,
  layoutValue,
  NO_HEADER_FOOTER_VALUE,
  OWN_HEADER_VALUE,
  SITE_DEFAULT_VALUE,
  storedFor,
  type EffectiveLayout,
  type LayoutChoicesState,
  type LayoutPickerView,
  type PickerOption,
  type StoredLayoutChoice,
} from "./layout-choice-view";
import { makeOwnHeader, undoOwnHeader } from "./layout-writes-client";
import { useRefreshOnReturn } from "./refresh-on-return";

/** The page's stored Layout reference, as the pages collection names it. */
const LAYOUT_FIELD = "layout";
/** The page's stored switch for no header or footer. */
const SWITCH_FIELD = "noHeaderFooter";
/** The page's title, which a header & footer made for it is named after. */
const TITLE_FIELD = "title";

/**
 * The open page's header & footer choice while it is not saved: what the
 * page is saved with, and what its menu now says. The Pages panel moves the
 * page between their "Used on N pages" counts before the Save stores it.
 */
export interface UnsavedPageChoice {
  readonly saved: StoredLayoutChoice;
  readonly chosen: StoredLayoutChoice;
  /**
   * False where the form's saved values are a pending working draft: the
   * counts read the live page, which may choose otherwise, so nothing is
   * moved. True, or absent, where they are the live page's.
   */
  readonly savedIsLive?: boolean;
}

/** The one page menu's unsaved choice, and the header & footers to drop. */
const pageChoice: {
  current: UnsavedPageChoice | null;
  readonly listeners: Set<() => void>;
  readonly droppers: Set<(setId: string) => void>;
  /** Who reads the header & footers again when the menu made or removed one. */
  readonly rereaders: Set<() => void>;
} = {
  current: null,
  listeners: new Set(),
  droppers: new Set(),
  rereaders: new Set(),
};

/** A header & footer was made or taken back from a page's menu. */
function announceSetsChanged(): void {
  for (const reread of pageChoice.rereaders) reread();
}

/**
 * Run `reread` whenever a page's menu makes or takes back a header & footer,
 * so a list of them (the Pages panel's) shows the change.
 */
export function useRereadOnSetsChanged(reread: () => void): void {
  useEffect(() => {
    pageChoice.rereaders.add(reread);
    return () => {
      pageChoice.rereaders.delete(reread);
    };
  }, [reread]);
}

/** Say the open page's unsaved choice, or null once it is saved. */
export function setUnsavedPageChoice(next: UnsavedPageChoice | null): void {
  pageChoice.current = next;
  for (const listener of pageChoice.listeners) listener();
}

function subscribeChoice(listener: () => void): () => void {
  pageChoice.listeners.add(listener);
  return () => pageChoice.listeners.delete(listener);
}

/** The open page's unsaved header & footer choice, or null when saved. */
export function useUnsavedPageChoice(): UnsavedPageChoice | null {
  return useSyncExternalStore(
    subscribeChoice,
    () => pageChoice.current,
    () => null
  );
}

/**
 * A header & footer is gone (deleted from the Pages panel): an open page
 * whose unsaved choice names it goes back to the site's own, and editing it
 * in place ends.
 */
export function dropPageChoiceOf(setId: string): void {
  askToEndRegionEditing(setId);
  for (const drop of pageChoice.droppers) drop(setId);
}

/**
 * The header & footer a stored choice counts for, as the counts route counts
 * it: the one it names, the site default for none, nothing for None.
 */
export function countedSetOf(
  choice: StoredLayoutChoice,
  defaultLayout: string | null
): string | null {
  if (choice.noHeaderFooter) return null;
  return layoutRelationId(choice.layout) ?? defaultLayout;
}

/**
 * Whether the open page's unsaved choice adds it to header & footer
 * `setId`'s pages: the choice counts for it, and the saved one does not.
 */
export function unsavedChoiceJoins(
  unsaved: UnsavedPageChoice | null,
  setId: string,
  defaultLayout: string | null
): boolean {
  if (unsaved === null) return false;
  return (
    countedSetOf(unsaved.chosen, defaultLayout) === setId &&
    countedSetOf(unsaved.saved, defaultLayout) !== setId
  );
}

/** Whether two stored choices say the same. */
function sameChoice(a: StoredLayoutChoice, b: StoredLayoutChoice): boolean {
  return (
    layoutRelationId(a.layout) === layoutRelationId(b.layout) &&
    a.noHeaderFooter === b.noHeaderFooter
  );
}

/**
 * The Layout choices, read as the author, with where the read stands.
 *
 * Asked about the page's `selected` Layout by id, so a Layout the list's bound
 * cut is still answered for, and searching titles when `search` is given. A new choice asks again; until the new answer
 * arrives the last one stands, so the picker and canvas never blank between
 * the two.
 */
function useLayoutChoices(
  enabled: boolean,
  selected: string | null,
  ask: { search?: string; pictures?: boolean } = {}
): {
  state: LayoutChoicesState;
  /** Whether `state` is the last answer, held while a new one is asked. */
  stale: boolean;
  retry: () => void;
} {
  // In the language being edited, so the regions read as the page reads.
  const locale = useDocumentLocale()?.code ?? null;
  const { search, pictures } = ask;
  const read = usePluginRoute<LayoutChoicesResponse>({
    plugin: PAGE_BUILDER_PLUGIN_NAME,
    path: layoutChoicesPath(selected, {
      locale,
      ...(search === undefined ? {} : { search }),
      ...(pictures === true ? { pictures } : {}),
    }),
    enabled,
    // Asked again on every mount, and when the author comes back to the tab
    // (below): a Layout published or made the default in another tab, from
    // "Edit Layout", is a choice the author should see when they return.
    staleTime: 0,
  });
  // A search's answer belongs to its own query, so a search holds nothing:
  // the last one's matches are not this one's.
  const holds = search === undefined;
  const [held, setHeld] = useState<LayoutChoicesResponse | undefined>(
    undefined
  );
  useEffect(() => {
    if (holds && read.data !== undefined) setHeld(read.data);
  }, [holds, read.data]);
  useRefreshOnReturn(enabled && holds, read.refetch);
  const state = useMemo((): LayoutChoicesState => {
    if (read.data !== undefined) return { kind: "ready", choices: read.data };
    if (read.error !== null) {
      // Refused by the route's gate: the author may not read Layouts, which
      // is a state the picker says rather than an error it reports.
      return (read.error as { status?: unknown }).status === 403
        ? { kind: "forbidden" }
        : { kind: "failed" };
    }
    return held === undefined
      ? { kind: "pending" }
      : { kind: "ready", choices: held };
  }, [read.data, read.error, held]);
  const stale =
    read.data === undefined && read.error === null && held !== undefined;
  return { state, stale, retry: read.refetch };
}

/**
 * Whether a cached read is one of this plugin's set choices reads, whatever
 * it asked, by the key the admin keeps a plugin route's read under:
 * `["plugin-route", path]`.
 */
function isLayoutChoicesRead(key: readonly unknown[]): boolean {
  const path = key[1];
  return (
    key[0] === "plugin-route" &&
    typeof path === "string" &&
    path.includes(PAGE_BUILDER_PLUGIN_NAME) &&
    path.includes(LAYOUT_CHOICES_ROUTE_PATH)
  );
}

/**
 * Ask every set choices read again, the canvas's own among them: after a
 * write that changes a set, the header and footer the page being edited is
 * drawn inside may have changed with it.
 */
export function useAskChoicesAgain(): () => void {
  const queryClient = useQueryClient();
  return useCallback(() => {
    void queryClient.invalidateQueries({
      predicate: query => isLayoutChoicesRead(query.queryKey),
    });
  }, [queryClient]);
}

/**
 * Whether this form is one of the plugin's pages: the pages collection's own
 * form, by the slug the site resolved, renamed or not.
 *
 * By identity rather than by the form's fields, because another collection
 * may hold a field of the same name; the picker must not draw there, register
 * a `layout` field, or write that collection's own switch.
 */
function useIsPageForm(
  given?: ReturnType<typeof useDocumentIdentity>
): boolean {
  const inEditor = useDocumentIdentity();
  // Told of the document where drawn outside its editor (a dialog beside it).
  const identity = given === undefined ? inEditor : given;
  const candidate = identity?.kind === "collection";
  const read = useBuilderRoute<PageCollectionResponse>({
    plugin: PAGE_BUILDER_PLUGIN_NAME,
    path: PAGE_COLLECTION_ROUTE_PATH,
    enabled: candidate,
  });
  return candidate && read.data?.pagesCollection === identity.slug;
}

/**
 * The stored values on a page's form, or `undefined` on any other form.
 *
 * Read with `useWatch`, which never registers a field, so asking adds nothing
 * to a form that is not a page's.
 */
function useStoredLayout<T extends FieldValues>(
  control: Control<T>
): { layout: unknown; noHeaderFooter: boolean } | undefined {
  const isPage = useIsPageForm();
  const watched = useWatchedLayout(control);
  return isPage ? watched : undefined;
}

/**
 * What a Single is drawn with: the site's default, as its route draws it when
 * given `layouts`. A Single has no picker and no switch, so this never reads
 * the form: a Single whose fields share the page fields' names chooses
 * nothing.
 */
const SINGLE_FOLLOWS_DEFAULT = { layout: null, noHeaderFooter: false } as const;

/**
 * The choice the canvas draws regions for: a page's stored values, the
 * site's default on a Single, or `undefined` on any other form.
 */
function useDrawnLayout<T extends FieldValues>(
  control: Control<T>
): {
  readonly stored: { layout: unknown; noHeaderFooter: boolean } | undefined;
  /** Whether this is a Single's form, which offers nothing to fill. */
  readonly single: boolean;
} {
  const stored = useStoredLayout(control);
  const single = useDocumentIdentity()?.kind === "single";
  return useMemo(
    () =>
      stored === undefined && single
        ? { stored: SINGLE_FOLLOWS_DEFAULT, single }
        : { stored, single: false },
    [stored, single]
  );
}

/** The two values as `control` holds them, whatever form it is. */
function useWatchedLayout<T extends FieldValues>(
  control: Control<T>
): { layout: unknown; noHeaderFooter: boolean } {
  const layout: unknown = useWatch({
    control,
    name: LAYOUT_FIELD as Path<T>,
  });
  const noHeaderFooter: unknown = useWatch({
    control,
    name: SWITCH_FIELD as Path<T>,
  });
  // One object per pair of values, so a reader keyed on it recomputes only
  // when the choice changes.
  return useMemo(
    () => ({ layout, noHeaderFooter: noHeaderFooter === true }),
    [layout, noHeaderFooter]
  );
}

/**
 * What a publish of the page puts it inside, as a readiness request names it:
 * the Layout its form names; the site's default when it names none and still
 * draws a header and footer; or neither, for "No header or footer" or a form
 * that is not a page's.
 */
export function usePageLayoutAsk<T extends FieldValues>(
  control: Control<T>
): { layout: string | null; siteDefault: boolean } {
  const stored = useStoredLayout(control);
  return useMemo(() => layoutAskOf(stored), [stored]);
}

/**
 * The same question as the page's stored values answer it: what the form
 * was last loaded or saved with (its default values, which a save resets),
 * not a choice made since and unsaved. For a publish of what is stored, such
 * as the parts chosen in "Choose what to publish…", which a menu opens
 * without saving. `document` names the page where this is drawn outside its
 * editor, as that dialog is.
 */
export function useSavedPageLayoutAsk<T extends FieldValues>(
  control: Control<T>,
  document?: ReturnType<typeof useDocumentIdentity>
): { layout: string | null; siteDefault: boolean } {
  const isPage = useIsPageForm(document);
  const { defaultValues } = useFormState({ control });
  const saved = defaultValues as Record<string, unknown> | undefined;
  const layout = saved?.[LAYOUT_FIELD];
  const noHeaderFooter = saved?.[SWITCH_FIELD] === true;
  return useMemo(
    () => layoutAskOf(isPage ? { layout, noHeaderFooter } : undefined),
    [isPage, layout, noHeaderFooter]
  );
}

/** The Layout a publish asks about, for a page's values, or none. */
function layoutAskOf(
  stored: { layout: unknown; noHeaderFooter: boolean } | undefined
): { layout: string | null; siteDefault: boolean } {
  if (stored === undefined || stored.noHeaderFooter) {
    return { layout: null, siteDefault: false };
  }
  const layout = selectedOf(stored);
  return { layout, siteDefault: layout === null };
}

/** The id the stored values select, which the choices are asked about. */
function selectedOf(
  stored: { layout: unknown; noHeaderFooter: boolean } | undefined
): string | null {
  return stored === undefined ? null : layoutRelationId(stored.layout);
}

/**
 * The page's Layout section for a settings surface, or null for a form that is
 * not a page's.
 *
 * A whole section, heading and description included, so any surface that
 * holds page settings places it without restating its words.
 */
export function usePageLayoutSettings<T extends FieldValues>(
  control: Control<T>
): JSX.Element | null {
  const isPage = useStoredLayout(control) !== undefined;
  return isPage ? <PageLayoutSection control={control} /> : null;
}

/** "Header and footer": what the section says, then the picker. */
function PageLayoutSection<T extends FieldValues>({
  control,
}: {
  control: Control<T>;
}): JSX.Element {
  const titleId = `${useId()}-title`;
  return (
    <section aria-labelledby={titleId} className="space-y-3">
      {/* The heading and its line together, then the picker a step below. */}
      <div className="space-y-1">
        <h3 id={titleId} className="text-sm font-semibold">
          Header and footer
        </h3>
        <p className="text-xs text-muted-foreground">
          Which header & footer this page is drawn inside.
        </p>
      </div>
      <PageLayoutPicker control={control} />
    </section>
  );
}

/**
 * The page's "Header & footer" menu, or nothing for a form that is not a
 * page's.
 *
 * Labelled and described as the admin's own fields are, so it is one product
 * with the form around it. The "why" line under it says which set is in
 * effect and why, and is the menu's description for a screen reader.
 */
export function PageLayoutPicker<T extends FieldValues>({
  control,
  disabled = false,
}: {
  control: Control<T>;
  /** The form cannot be edited (read-only document, no rights). */
  disabled?: boolean;
}): JSX.Element | null {
  const stored = useStoredLayout(control);
  // A site that draws its header and footer in code: the menu would change
  // nothing it shows, so there is none. The page's stored choice is kept.
  const inCode = useHeaderFooterInCode();
  if (stored === undefined || inCode) return null;
  return <Picker control={control} stored={stored} disabled={disabled} />;
}

/**
 * The "Header & footer" menu for a page not made yet: the same picker, over
 * the New page dialog's own small form, which holds the two values and is
 * known to make a page. "Manage headers & footers" is left out there, since
 * it would leave the dialog and what is typed in it.
 */
export function NewPageLayoutPicker<T extends FieldValues>({
  control,
}: {
  control: Control<T>;
}): JSX.Element | null {
  const stored = useWatchedLayout(control);
  // None where the site draws its header and footer in code, as on a page.
  if (useHeaderFooterInCode()) return null;
  return (
    <Picker control={control} stored={stored} disabled={false} manage={false} />
  );
}

/** Above this many sets the menu is searched rather than scrolled. */
const SEARCH_ABOVE = 10;

/**
 * How many sets the site has, as the answer lists them. Counted from the
 * answer rather than the menu's rows: the menu draws the default set as
 * "Site default" and drops its named row, so its rows run one short of the
 * sets whenever the page follows the default. Before an answer, the rows
 * named are all there is to count.
 */
function setCount(state: LayoutChoicesState, view: LayoutPickerView): number {
  if (state.kind === "ready") return state.choices.items.length;
  return view.options.filter(
    option =>
      option.value !== SITE_DEFAULT_VALUE &&
      option.value !== NO_HEADER_FOOTER_VALUE
  ).length;
}

/**
 * Each option's picture. Every listed set's definitions are asked for once
 * the menu first opens, not before, so a page's form opens with the canvas's
 * own read only; until they arrive, the two sets the page can be drawn inside
 * (its own and the default) are drawn from that read.
 */
function useOptionPictures(
  opened: boolean,
  selected: string | null,
  state: LayoutChoicesState,
  /** What a search found, past the list: its sets' definitions, once in. */
  found: LayoutChoicesResponse["meta"]["regionDefinitions"] | undefined
): (option: PickerOption) => JSX.Element {
  const [wanted, setWanted] = useState(false);
  useEffect(() => {
    if (opened) setWanted(true);
  }, [opened]);
  const { state: all } = useLayoutChoices(wanted, selected, {
    pictures: true,
  });
  const listed =
    all.kind === "ready"
      ? all.choices.meta.regionDefinitions
      : state.kind === "ready"
        ? state.choices.meta.regionDefinitions
        : NO_DEFINITIONS;
  // A search's matches can sit past the list, so their definitions come with
  // the search's own answer, drawn beside the list's.
  const definitions = useMemo(
    () => (found === undefined ? listed : { ...listed, ...found }),
    [listed, found]
  );
  // Answered, or failed: a region still without its definition then draws
  // the broken-picture icon rather than waiting on a read that is done.
  const settled = all.kind !== "pending";
  const picture = useSetPictures(definitions, settled);
  return option => <>{picture(option.picture)}</>;
}

const NO_DEFINITIONS: LayoutChoicesResponse["meta"]["regionDefinitions"] = {};

/** Where "Manage headers & footers ↗" opens: the admin's list of sets. */
function manageHrefOf(state: LayoutChoicesState): string | undefined {
  if (state.kind !== "ready") return undefined;
  return `/admin/collections/${encodeURIComponent(state.choices.meta.layoutsCollection)}`;
}

function Picker<T extends FieldValues>({
  control,
  stored,
  disabled,
  manage = true,
}: {
  control: Control<T>;
  stored: { layout: unknown; noHeaderFooter: boolean };
  disabled: boolean;
  /** Whether the menu offers "Manage headers & footers". */
  manage?: boolean;
}): JSX.Element {
  // Registered only here, once the form is known to hold both fields.
  const { field: layoutField, fieldState } = useController({
    control,
    name: LAYOUT_FIELD as Path<T>,
  });
  const { field: switchField } = useController({
    control,
    name: SWITCH_FIELD as Path<T>,
  });
  const selected = selectedOf(stored);
  const { state, retry } = useLayoutChoices(true, selected);
  // "Use a different header on this page" is offered in the builder only,
  // where the new header can be edited in place at once.
  const inBuilder = useContext(ManageSetsContext) !== null;
  const view = layoutPickerView(stored, state, {
    offerOwnHeader: manage && inBuilder,
  });
  const [open, setOpen] = useState(false);
  const id = useId();
  const whyId = `${id}-why`;
  const errorId = `${id}-error`;
  // A save the server refused for this field, such as a set being removed.
  // The `layout` field is hidden from the form, so this menu is the only
  // place the reason can be shown.
  const refused = fieldState.error?.message;

  const write = useCallback(
    (next: { layout: unknown; noHeaderFooter: boolean }) => {
      layoutField.onChange(next.layout);
      switchField.onChange(next.noHeaderFooter);
    },
    [layoutField, switchField]
  );
  const ownHeader = useOwnHeader(control, stored, write);
  const choose = (value: string) => {
    if (value === OWN_HEADER_VALUE) {
      ownHeader();
      return;
    }
    write(storedFor(value, stored));
  };
  const { picture, searchProps } = usePickerSearch(open, stored, view, state);

  return (
    <div className="flex min-w-0 flex-col gap-1.5" data-slot="page-layout">
      <Label htmlFor={id}>Header & footer</Label>
      <HeaderFooterMenu
        id={id}
        describedBy={describedByOf(whyId, errorId, refused)}
        invalid={refused !== undefined}
        view={view}
        pending={state.kind === "pending"}
        disabled={disabled || view.readOnly}
        open={open}
        onOpenChange={setOpen}
        onChoose={choose}
        picture={picture}
        {...searchProps}
        {...(manage ? withManage(manageHrefOf(state)) : {})}
      />
      <WhyLine id={whyId} view={view} state={state} retry={retry} />
      <RefusedLine id={errorId} refused={refused} />
    </div>
  );
}

/**
 * A header & footer deleted from the Pages panel: a choice of it, not saved
 * yet, goes back to the site's own.
 */
function useDropDeletedChoice(
  stored: StoredLayoutChoice,
  write: (next: StoredLayoutChoice) => void,
  follow: boolean
): void {
  const latest = useRef(stored);
  useEffect(() => {
    latest.current = stored;
  }, [stored]);
  useEffect(() => {
    if (!follow) return;
    const drop = (setId: string) => {
      if (layoutRelationId(latest.current.layout) !== setId) return;
      write({ layout: null, noHeaderFooter: false });
    };
    pageChoice.droppers.add(drop);
    return () => {
      pageChoice.droppers.delete(drop);
    };
  }, [write, follow]);
}

/**
 * The menu's search and its options' pictures. More sets than ten, or than
 * one answer lists: the menu searches titles on the server, so every set
 * the author may read can be found and chosen.
 */
function usePickerSearch(
  open: boolean,
  stored: StoredLayoutChoice,
  view: LayoutPickerView,
  state: LayoutChoicesState
): {
  picture: (option: PickerOption) => JSX.Element;
  /** The menu's `search`, where the menu searches. */
  searchProps: { search?: MenuSearch };
} {
  const capped = state.kind === "ready" && state.choices.meta.more;
  const searchable = capped || setCount(state, view) > SEARCH_ABOVE;
  const { definitions: foundDefinitions, ...search } = useLayoutSearch(
    open && searchable,
    stored,
    view
  );
  const picture = useOptionPictures(
    open,
    selectedOf(stored),
    state,
    foundDefinitions
  );
  const searchProps = searchable
    ? { search: { ...search, ...(capped ? { note: CAPPED_NOTE } : {}) } }
    : {};
  return { picture, searchProps };
}

/**
 * The open page's header & footer choice, followed for as long as the page
 * is open in the builder, not only while one of its menus is drawn: the
 * right panel's menu goes while a block is selected or the header is edited
 * in place, and the form still holds the choice. The Pages panel's counts
 * and "Not saved yet", and the in-place bar's count, read it; a header &
 * footer deleted there takes an unsaved choice of it back to the site's own.
 */
export function usePageChoiceFollowed<T extends FieldValues>(
  control: Control<T>,
  follow: boolean
): void {
  const stored = useWatchedLayout(control);
  // The form holds a pending working draft where there is one: its saved
  // choice is then not the live page's, which the counts read.
  const savedIsLive = useDocumentStatus()?.hasWorkingDraft !== true;
  useUnsavedChoiceShared(control, stored, follow, savedIsLive);
  // Written through the page's form, which the builder sits inside.
  const form = useFormContext() as ReturnType<typeof useFormContext> | null;
  const write = useCallback(
    (next: StoredLayoutChoice) => {
      if (form === null) return;
      form.setValue(LAYOUT_FIELD, next.layout, { shouldDirty: true });
      form.setValue(SWITCH_FIELD, next.noHeaderFooter, { shouldDirty: true });
    },
    [form]
  );
  useDropDeletedChoice(stored, write, follow);
}

/**
 * Share the open page's unsaved choice, in the builder, for the Pages
 * panel's counts: what the form was saved with beside what it says now.
 * Shared from the one hook that follows the page, so its own end clears it.
 */
function useUnsavedChoiceShared<T extends FieldValues>(
  control: Control<T>,
  stored: StoredLayoutChoice,
  share: boolean,
  savedIsLive: boolean
): void {
  const { defaultValues } = useFormState({ control });
  const savedLayout: unknown = (
    defaultValues as Record<string, unknown> | undefined
  )?.[LAYOUT_FIELD];
  const savedSwitch = (defaultValues as Record<string, unknown> | undefined)?.[
    SWITCH_FIELD
  ];
  const savedId = layoutRelationId(savedLayout);
  const saved = useMemo(
    () => ({ layout: savedId, noHeaderFooter: savedSwitch === true }),
    [savedId, savedSwitch]
  );
  useEffect(() => {
    if (!share) return;
    setUnsavedPageChoice(
      sameChoice(saved, stored) ? null : { saved, chosen: stored, savedIsLive }
    );
  }, [share, saved, stored, savedIsLive]);
  // A Save that changed the page's choice changes which pages a header
  // reaches, so every component's facts are asked again.
  const savedOnce = useRef(saved);
  useEffect(() => {
    if (savedOnce.current === saved) return;
    savedOnce.current = saved;
    if (share) askComponentFactsAgain();
  }, [share, saved]);
  // The page left, or no longer followed: nothing unsaved is said.
  useEffect(() => {
    if (!share) return;
    return () => setUnsavedPageChoice(null);
  }, [share]);
}

/**
 * The header each page menu made for its page, by the header & footer it is
 * in: the in-place bar counts the open page among that header's pages until
 * the page is saved choosing it.
 */
const madeHeaders = new Map<string, string>();

/** The header made for the open page in header & footer `setId`, if any. */
export function madeHeaderOf(setId: string): string | undefined {
  return madeHeaders.get(setId);
}

/** Remember the header a page menu made, in header & footer `setId`. */
export function rememberMadeHeader(setId: string, headerId: string): void {
  madeHeaders.set(setId, headerId);
}

/** How the toast's Undo reads and writes the page's choice. */
interface ChoiceHandle {
  readonly read: () => StoredLayoutChoice;
  readonly write: (next: StoredLayoutChoice) => void;
}

/**
 * The page's choice, read and written through its form, so the Undo works
 * once the menu that made the header is gone (the right panel shows the
 * header while it is edited, then the region it leaves selected). Without
 * the form's own context, through the menu's fields.
 */
function useChoiceHandle(
  stored: StoredLayoutChoice,
  write: (next: StoredLayoutChoice) => void
): ChoiceHandle {
  const form = useFormContext() as ReturnType<typeof useFormContext> | null;
  const latest = useRef({ stored, write });
  useEffect(() => {
    latest.current = { stored, write };
  }, [stored, write]);
  return useMemo(() => {
    if (form === null) {
      return {
        read: () => latest.current.stored,
        write: next => latest.current.write(next),
      };
    }
    return {
      read: () => ({
        layout: form.getValues(LAYOUT_FIELD) as unknown,
        noHeaderFooter: form.getValues(SWITCH_FIELD) === true,
      }),
      write: next => {
        form.setValue(LAYOUT_FIELD, next.layout, { shouldDirty: true });
        form.setValue(SWITCH_FIELD, next.noHeaderFooter, {
          shouldDirty: true,
        });
      },
    };
  }, [form]);
}

/**
 * "Use a different header on this page": make the page its own header &
 * footer (a copy of the site header, the same footer, named after the page),
 * choose it, and start editing its header in place once the canvas draws
 * it. The page's next Save stores the choice, as any other. Until then the
 * toast's Undo takes it back: the choice and the new header & footer.
 */
function useOwnHeader<T extends FieldValues>(
  control: Control<T>,
  stored: StoredLayoutChoice,
  write: (next: StoredLayoutChoice) => void
): () => void {
  const typedTitle: unknown = useWatch({
    control,
    name: TITLE_FIELD as Path<T>,
  });
  const [busy, setBusy] = useState(false);
  const handle = useChoiceHandle(stored, write);
  return useCallback(() => {
    if (busy) return;
    const title =
      typeof typedTitle === "string" && typedTitle.trim() !== ""
        ? typedTitle.trim()
        : "This page";
    const before = handle.read();
    setBusy(true);
    makeOwnHeader(title).then(
      made => {
        setBusy(false);
        // A choice the author made while it was being made wins: the made
        // header & footer is taken back, unused, and nothing is opened.
        if (!sameChoice(handle.read(), before)) {
          void undoOwnHeader(made).then(announceSetsChanged, () => undefined);
          return;
        }
        rememberMadeHeader(made.id, made.header.id);
        handle.write({ layout: made.id, noHeaderFooter: false });
        announceSetsChanged();
        askToEditRegion(made.id, "header");
        offerUndo(made, title, before, handle);
      },
      (error: unknown) => {
        setBusy(false);
        toast.error(
          error instanceof Error && error.message !== ""
            ? error.message
            : "The header could not be made. Try again."
        );
      }
    );
  }, [busy, typedTitle, handle]);
}

/**
 * The toast saying the page has its own header, with its Undo. Offered until
 * it is used or closed: the header is edited first, and Undo waits for its
 * Done. The server takes the header & footer back first, and refuses while a
 * saved page names it; only then does the page's choice go back.
 */
function offerUndo(
  made: MadeOwnHeader,
  title: string,
  before: StoredLayoutChoice,
  handle: ChoiceHandle
): void {
  toast.success(ownHeaderMade(title), {
    duration: Number.POSITIVE_INFINITY,
    closeButton: true,
    action: {
      label: "Undo",
      onClick: event => {
        // The header being edited is the one to delete: its editing ends
        // first, by Done, so no work in it is dropped unasked. The toast
        // stays, so Undo is still there after Done.
        if (isEditingRegionOf(made.id)) {
          event.preventDefault();
          toast.error("Press Done on the header first, then Undo.");
          return;
        }
        forgetRegionEditAsk(made.id);
        undoOwnHeader(made).then(
          header => {
            madeHeaders.delete(made.id);
            if (layoutRelationId(handle.read().layout) === made.id) {
              handle.write(before);
            }
            announceSetsChanged();
            if (header === "kept") {
              toast.message(
                `${made.header.title} stays in Components, used by nothing.`
              );
            } else if (header === "in-use") {
              toast.message(ownHeaderKeptInUse(made.title));
            } else if (header === "unchecked") {
              toast.message(ownHeaderKeptUnchecked(made.title));
            } else if (header === "unfinished") {
              toast.message(ownHeaderDeleteUnfinished(made.title));
            }
          },
          (error: unknown) => {
            announceSetsChanged();
            toast.error(
              error instanceof Error && error.message !== ""
                ? error.message
                : "The header & footer could not be taken back. Delete it from the Pages panel."
            );
          }
        );
      },
    },
  });
}

/** The menu's "Manage headers & footers ↗", where there is a list to open. */
function withManage(href: string | undefined): { manageHref?: string } {
  return href === undefined ? {} : { manageHref: href };
}

/** The menu's description: why the set applies, and a refusal if any. */
function describedByOf(
  whyId: string,
  errorId: string,
  refused: string | undefined
): string {
  return refused === undefined ? whyId : `${whyId} ${errorId}`;
}

/** The server's reason a save was refused for this field, under the menu. */
function RefusedLine({
  id,
  refused,
}: {
  id: string;
  refused: string | undefined;
}): JSX.Element | null {
  if (refused === undefined) return null;
  return (
    <p id={id} role="alert" className="text-xs text-destructive">
      {refused}
    </p>
  );
}

/** How long typing pauses before set titles are searched again. */
const SEARCH_PAUSE_MS = 200;

/** The words under a capped list, saying how to reach the rest. */
const CAPPED_NOTE = "Showing the first 200; search to find more.";

/**
 * The menu's search: what is typed, the server's answer for it once the
 * typing pauses, and the options to show.
 *
 * Searching from the first keystroke: what is typed is the query, and until
 * its own answer arrives nothing shown may claim to match it. A search's
 * answer belongs to its own query, so the last one's matches are never shown
 * for the next. Titles are matched by the database, by its own collation, so
 * a search finds what the site's own search would.
 */
function useLayoutSearch(
  open: boolean,
  stored: { layout: unknown; noHeaderFooter: boolean },
  view: LayoutPickerView
): MenuSearch & {
  /** The answered search's set definitions, for its matches' pictures. */
  definitions: LayoutChoicesResponse["meta"]["regionDefinitions"] | undefined;
} {
  const [typed, setTyped] = useState("");
  const [search, setSearch] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setSearch(typed.trim()), SEARCH_PAUSE_MS);
    return () => clearTimeout(timer);
  }, [typed]);
  const searching = typed.trim() !== "";
  const { state: found, retry } = useLayoutChoices(
    open && search !== "",
    selectedOf(stored),
    // With the pictures of what it finds, which may be past the list.
    { search, pictures: true }
  );
  const current = searching && search === typed.trim();
  const answered = current && found.kind === "ready";
  const failed =
    current && (found.kind === "failed" || found.kind === "forbidden");
  const options = !searching
    ? view.options
    : found.kind === "ready" && answered
      ? matchingOptions(stored, found)
      : [];
  const definitions =
    answered && found.kind === "ready"
      ? found.choices.meta.regionDefinitions
      : undefined;
  return {
    typed,
    setTyped,
    searching,
    answered,
    failed,
    options,
    retry,
    definitions,
  };
}

/**
 * The options a search found: exactly the rows the server says matched.
 *
 * The answer also carries rows the route adds whatever the query (the page's
 * own set and the default), and the view adds the default and "None" to
 * every list; none of those matched, so none is a result, and "No header &
 * footer sets match." can say so. Which rows matched is the server's answer
 * alone: the database compares by its own collation ("cafe" finds "Café" on
 * one dialect), which no comparison here could repeat. The current choice
 * stays in the trigger.
 */
function matchingOptions(
  stored: { layout: unknown; noHeaderFooter: boolean },
  found: Extract<LayoutChoicesState, { kind: "ready" }>
): PickerOption[] {
  const matched = new Set(found.choices.meta.matched.map(layoutValue));
  return layoutPickerView(stored, found).options.filter(option =>
    matched.has(option.value)
  );
}

/** Which set is in effect and why; or the read's own state. */
function WhyLine({
  id,
  view,
  state,
  retry,
}: {
  id: string;
  view: LayoutPickerView;
  state: LayoutChoicesState;
  retry: () => void;
}): JSX.Element {
  if (state.kind === "failed") {
    return (
      <p
        id={id}
        className="flex items-center gap-2 text-xs text-muted-foreground"
      >
        Couldn&apos;t load headers & footers
        <Button type="button" variant="ghost" size="sm" onClick={retry}>
          Try again
        </Button>
      </p>
    );
  }
  return (
    <p id={id} className="text-xs text-muted-foreground" aria-live="polite">
      {state.kind === "pending" ? "Loading headers & footers…" : view.why}
    </p>
  );
}

/**
 * What the sidebar card for a selected header or footer is drawn from: the
 * component the region places, the set it comes from, whether it is the
 * site's untouched starter, and which part has changes a visitor does not
 * see yet.
 */
export interface RegionCardFacts {
  readonly area: RegionArea;
  readonly componentId: string;
  /** The header & footer set the region comes from, by id. */
  readonly setId: string;
  /** The title of the header & footer set the region comes from. */
  readonly setTitle: string;
  /** Whether that set is the site default, called the site's own. */
  readonly isDefault?: boolean;
  readonly starter: boolean;
  readonly note?: string;
  /**
   * Shown on a Single, which always shows the site default: a different
   * header is chosen in the builder's list of sets, not in its settings.
   */
  readonly single?: true;
}

/**
 * An area of the site's default set that shows nothing, on a page that
 * follows the default: where the canvas draws its "No header yet" band.
 */
export interface EmptyDefaultArea {
  readonly area: RegionArea;
  /** The default set, by id: where a header made or chosen here goes. */
  readonly setId: string;
  readonly setTitle: string;
}

/** The regions drawn around the page, their Layers rows and their cards. */
export interface PageLayoutRegions {
  readonly canvas: readonly CanvasRegion[];
  readonly layers: readonly LayersRegionRow[];
  readonly cards: readonly RegionCardFacts[];
  /** The default's empty areas, while the page follows the default. */
  readonly empty: readonly EmptyDefaultArea[];
  /** Whether the page follows the site default: names no set, not off. */
  readonly followsDefault: boolean;
}

/** What a header or footer is called in the editor. */
export function siteRegionName(area: RegionArea): string {
  return area === "header" ? "Site header" : "Site footer";
}

/**
 * The regions the editor draws around the page, from the unsaved values.
 *
 * Read from the form as it stands, so changing the picker redraws the canvas
 * at once, before anything is saved. Drawn from the PUBLISHED Layout and
 * components the choices read returned: the canvas shows what a visitor gets.
 */
export function usePageLayoutRegions<T extends FieldValues>(
  control: Control<T>,
  canvasRoot: HTMLElement | null
): PageLayoutRegions & {
  /**
   * Read the regions again: after a header published from the page, the
   * canvas draws the new published version, and after a draft, its note.
   */
  readonly reread: () => void;
} {
  const { stored, single } = useDrawnLayout(control);
  const { state, stale, retry } = useLayoutChoices(
    stored !== undefined,
    selectedOf(stored)
  );
  // Nothing new while the answer for a new choice is on its way: the held one
  // lacks the new Layout's definitions, so drawing from it would show its
  // regions as missing components for a moment. The last regions drawn stay.
  // A Single's cards say so: it always shows the default, so a different
  // header is chosen in the sets, not in its settings.
  const fresh = useMemo(() => {
    if (stale) return undefined;
    const drawn = regionsOf(stored, state, canvasRoot);
    return single ? { ...drawn, cards: drawn.cards.map(asSingles) } : drawn;
  }, [stale, stored, state, canvasRoot, single]);
  const [shown, setShown] = useState(NOTHING_DRAWN);
  useEffect(() => {
    if (fresh !== undefined) setShown(fresh);
  }, [fresh]);
  // A site that draws its header and footer in code draws them itself: the
  // canvas shows no regions of a set, whatever the page's stored choice.
  const inCode = useHeaderFooterInCode();
  const drawn = inCode ? NOTHING_DRAWN : (fresh ?? shown);
  return useMemo(
    () => ({ ...drawn, reread: () => void retry() }),
    [drawn, retry]
  );
}

/** A card's facts on a Single, which always shows the site default. */
function asSingles(card: RegionCardFacts): RegionCardFacts {
  return { ...card, single: true };
}

/** What is drawn before any answer has arrived. */
const NOTHING_DRAWN: PageLayoutRegions = {
  canvas: [],
  layers: [],
  cards: [],
  empty: [],
  followsDefault: false,
};

/** Whether a page follows the site default: it names no set, and is not off. */
function followsDefaultOf(stored: {
  layout: unknown;
  noHeaderFooter: boolean;
}): boolean {
  return layoutRelationId(stored.layout) === null && !stored.noHeaderFooter;
}

/** The areas a set has, header first. */
const AREAS: readonly RegionArea[] = ["header", "footer"];

/**
 * The default's areas that show nothing, for a page that follows the
 * default: one naming no set and not switched off. Asked of the PUBLISHED
 * areas the set fills, the ones a visitor gets, so a header still loading is
 * never taken for none. Nothing for a default that is not published or is
 * being removed: no page is drawn inside it.
 */
function emptyDefaultAreasOf(
  stored: { layout: unknown; noHeaderFooter: boolean },
  choices: LayoutChoicesResponse
): readonly EmptyDefaultArea[] {
  if (!followsDefaultOf(stored)) return [];
  const { defaultLayout } = choices.meta;
  const set = choices.items.find(item => item.id === defaultLayout);
  if (set === undefined || !set.published || set.removal !== undefined) {
    return [];
  }
  return AREAS.filter(area => !set.areasFilled.includes(area)).map(area => ({
    area,
    setId: set.id,
    setTitle: set.title,
  }));
}

/** The regions to draw for `stored`, their Layers rows and their cards. */
function regionsOf(
  stored: { layout: unknown; noHeaderFooter: boolean } | undefined,
  state: LayoutChoicesState,
  canvasRoot: HTMLElement | null
): PageLayoutRegions {
  if (stored === undefined || state.kind !== "ready") return NOTHING_DRAWN;
  const empty = emptyDefaultAreasOf(stored, state.choices);
  const followsDefault = followsDefaultOf(stored);
  const effective = layoutPickerView(stored, state).effective;
  if (effective === null || effective.regions.length === 0) {
    return { ...NOTHING_DRAWN, empty, followsDefault };
  }
  const { meta } = state.choices;
  const definitions = new Map<string, BlockDocument>(
    Object.entries(meta.regionDefinitions)
  );
  const canvas = effective.regions.map(
    (region): CanvasRegion => ({
      area: region.area,
      document: regionDocument([region]),
      definitions,
      ...regionWords(effective, region, meta),
      ...editOf(effective, meta),
    })
  );
  const layers = effective.regions.map(
    (region): LayersRegionRow => ({
      area: region.area,
      name: regionWords(effective, region, meta).name,
      origin: headerAndFooterLabel(
        effective.title,
        effective.id === meta.defaultLayout
      ),
      onActivate: () => {
        // Shown and focused on the canvas, where it is selected.
        const drawn = canvasRoot?.querySelector<HTMLElement>(
          `[data-nx-region="${region.area}"]`
        );
        drawn?.scrollIntoView({ block: "nearest" });
        drawn?.focus();
      },
    })
  );
  const cards = effective.regions.map(
    (region): RegionCardFacts => ({
      area: region.area,
      componentId: region.componentId,
      setId: effective.id,
      setTitle: effective.title,
      isDefault: effective.id === meta.defaultLayout,
      starter: starterOf(region, meta) === region.area,
      ...noteOf(effective, region, meta),
    })
  );
  return { canvas, layers, cards, empty, followsDefault };
}

/** The area the region's component is the untouched starter for, if any. */
function starterOf(
  region: EffectiveLayout["regions"][number],
  meta: LayoutChoicesResponse["meta"]
): RegionArea | undefined {
  return meta.regionComponents[region.componentId]?.untouchedStarter;
}

/**
 * What a region is called on the canvas: where it comes from, or, while it
 * shows the site's starter header or footer as seeded, that it is the
 * starter, so an author knows it is theirs to edit or replace.
 */
function regionWords(
  effective: EffectiveLayout,
  region: EffectiveLayout["regions"][number],
  meta: LayoutChoicesResponse["meta"]
): Pick<CanvasRegion, "label" | "badge" | "name"> {
  return regionNaming(
    { title: effective.title, isDefault: effective.id === meta.defaultLayout },
    region.area,
    starterOf(region, meta) === region.area
  );
}

/** The header & footer a region comes from: its title, and whether it is the site default. */
export interface RegionSource {
  readonly title: string;
  readonly isDefault: boolean;
}

/**
 * What a region of the header & footer `source` is called on the canvas and
 * in Layers: where it comes from ("from the site default", "from Header &
 * footer: Landing"), or, while it shows the site's starter as seeded, that
 * it is the starter, so an author knows it is theirs to edit or replace.
 */
export function regionNaming(
  source: RegionSource,
  area: RegionArea,
  starter: boolean
): Pick<CanvasRegion, "label" | "badge" | "name"> {
  const shown = headerAndFooterLabel(source.title, source.isDefault);
  const from = source.isDefault ? "from the site default" : `from ${shown}`;
  if (starter) {
    return {
      label: `${STARTER_NAMES[area]}, ${from}`,
      badge: STARTER_BADGES[area],
      name: STARTER_NAMES[area],
    };
  }
  const name = siteRegionName(area);
  return {
    label: `${name}, ${from}`,
    badge: `${name} · ${shown}`,
    name,
  };
}

/** The starter's names, as its region is called. */
const STARTER_NAMES: Readonly<Record<RegionArea, string>> = {
  header: "Starter header",
  footer: "Starter footer",
};

/** The starter's short tags on the canvas. */
const STARTER_BADGES: Readonly<Record<RegionArea, string>> = {
  header: "Starter header · edit or replace",
  footer: "Starter footer",
};

/** The way to edit the Layout, for an author who may: a new tab. */
function editOf(
  effective: EffectiveLayout,
  meta: LayoutChoicesResponse["meta"]
): Pick<CanvasRegion, "edit"> {
  if (!meta.canUpdateLayouts) return {};
  return {
    edit: {
      href: `/admin/collections/${encodeURIComponent(meta.layoutsCollection)}/${encodeURIComponent(effective.id)}`,
      text: "Edit header & footer ↗",
      name: `Edit ${headerAndFooterLabel(effective.title, effective.id === meta.defaultLayout)} (opens in a new tab)`,
    },
  };
}

/** Which part has changes a visitor does not see yet, when one does. */
function noteOf(
  effective: EffectiveLayout,
  region: EffectiveLayout["regions"][number],
  meta: LayoutChoicesResponse["meta"]
): Pick<RegionCardFacts, "note"> {
  if (effective.draftChangesNotLive) {
    return {
      note: `Draft changes not live: ${headerAndFooterLabel(effective.title, effective.id === meta.defaultLayout)}`,
    };
  }
  return meta.regionComponents[region.componentId]?.draftChangesNotLive === true
    ? { note: `Draft changes not live: ${region.area} component` }
    : {};
}
