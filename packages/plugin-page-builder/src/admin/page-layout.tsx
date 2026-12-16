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
import { layoutRelationId, type PagePart } from "@nextlyhq/blocks-engine";
import {
  useDocumentField,
  useDocumentIdentity,
  useDocumentLocale,
  useDocumentStatus,
  usePluginRoute,
} from "@nextlyhq/plugin-sdk/admin";
import { useQueryClient } from "@tanstack/react-query";
import {
  useCallback,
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
  type UseFormReturn,
} from "react-hook-form";

import {
  LAYOUT_CHOICES_ROUTE_PATH,
  layoutChoicesPath,
  PAGE_COLLECTION_ROUTE_PATH,
  type LayoutChoicesResponse,
  type PageCollectionResponse,
} from "../layout-choices-contract";
import { PAGE_BUILDER_PLUGIN_NAME } from "../library-contract";

import { useBuilderRoute } from "./builder-route-read";
import { askComponentFactsAgain } from "./component-facts-client";
import { askToEndRegionEditing } from "./editor/header-footer/region-edit-asks";
import { useHeaderFooterInCode } from "./header-footer-in-code";
import type {
  LayoutChoicesState,
  StoredLayoutChoice,
} from "./layout-choice-view";
import { PagePartRows, UseAnotherPart, usePartMenu } from "./page-part-rows";
import {
  PART_FIELDS,
  type PartsWrite,
  type StoredPageParts,
} from "./page-parts-view";
import {
  NOTHING_DRAWN,
  regionsOf,
  type PageLayoutRegions,
  type RegionCardFacts,
} from "./page-regions";
import { useRefreshOnReturn } from "./refresh-on-return";

// The canvas's regions and their cards are drawn in their own module; their
// names are offered from here, where the editor has always read them.
export {
  siteRegionName,
  type PageLayoutRegions,
  type RegionCardFacts,
} from "./page-regions";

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
} = {
  current: null,
  listeners: new Set(),
  droppers: new Set(),
};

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
  ask: {
    search?: string;
    pictures?: boolean;
    /** The components the page chooses for its parts, answered for. */
    parts?: { header: string | null; footer: string | null };
  } = {}
): {
  state: LayoutChoicesState;
  /** Whether `state` is the last answer, held while a new one is asked. */
  stale: boolean;
  retry: () => void;
} {
  // In the language being edited, so the regions read as the page reads.
  const locale = useDocumentLocale()?.code ?? null;
  const { search, pictures, parts } = ask;
  const read = usePluginRoute<LayoutChoicesResponse>({
    plugin: PAGE_BUILDER_PLUGIN_NAME,
    path: layoutChoicesPath(selected, {
      locale,
      ...(search === undefined ? {} : { search }),
      ...(pictures === true ? { pictures } : {}),
      ...(parts === undefined ? {} : { parts }),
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
): StoredPageParts | undefined {
  const isPage = useIsPageForm();
  const watched = useWatchedParts(control);
  return isPage ? watched : undefined;
}

/** The six values a page stores about its header and footer, as `control` holds them. */
function useWatchedParts<T extends FieldValues>(
  control: Control<T>
): StoredPageParts {
  const { layout, noHeaderFooter } = useWatchedLayout(control);
  const [header, noHeader, footer, noFooter] = useWatch({
    control,
    name: [
      PART_FIELDS.header.component,
      PART_FIELDS.header.none,
      PART_FIELDS.footer.component,
      PART_FIELDS.footer.none,
    ] as Path<T>[],
  }) as unknown[];
  const headerId = layoutRelationId(header);
  const footerId = layoutRelationId(footer);
  // One object per set of values, so a reader keyed on it recomputes only
  // when the choice changes.
  return useMemo(
    () => ({
      layout,
      noHeaderFooter,
      header: headerId,
      noHeader: noHeader === true,
      footer: footerId,
      noFooter: noFooter === true,
    }),
    [layout, noHeaderFooter, headerId, noHeader, footerId, noFooter]
  );
}

/**
 * The choices read for a page's stored values: about its set, and the
 * components its parts name. One read, shared by its rows, the canvas and
 * the selected header's card, which ask it with the same values.
 */
function usePageChoices(
  stored: StoredPageParts | undefined
): ReturnType<typeof useLayoutChoices> {
  const header = layoutRelationId(stored?.header);
  const footer = layoutRelationId(stored?.footer);
  const parts = useMemo(() => ({ header, footer }), [header, footer]);
  return useLayoutChoices(stored !== undefined, selectedOf(stored), {
    parts,
  });
}

/**
 * What a Single is drawn with: the site's default, as its route draws it when
 * given `layouts`. A Single has no picker and no switch, so this never reads
 * the form: a Single whose fields share the page fields' names chooses
 * nothing.
 */
const SINGLE_FOLLOWS_DEFAULT: StoredPageParts = {
  layout: null,
  noHeaderFooter: false,
  header: null,
  noHeader: false,
  footer: null,
  noFooter: false,
};

/**
 * The choice the canvas draws regions for: a page's stored values, the
 * site's default on a Single, or `undefined` on any other form.
 */
function useDrawnLayout<T extends FieldValues>(
  control: Control<T>
): {
  readonly stored: StoredPageParts | undefined;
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
          Which header and footer this page shows.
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
  return <PartRows control={control} stored={stored} disabled={disabled} />;
}

/**
 * The page's Header and Footer rows over its form: each choice writes the six
 * stored values together, registered here once the form is known to be a
 * page's.
 */
function PartRows<T extends FieldValues>({
  control,
  stored,
  disabled,
}: {
  control: Control<T>;
  stored: StoredPageParts;
  disabled: boolean;
}): JSX.Element {
  const layout = useController({ control, name: LAYOUT_FIELD as Path<T> });
  const fields = {
    layout: layout.field,
    noHeaderFooter: useController({ control, name: SWITCH_FIELD as Path<T> })
      .field,
    header: useController({
      control,
      name: PART_FIELDS.header.component as Path<T>,
    }).field,
    noHeader: useController({
      control,
      name: PART_FIELDS.header.none as Path<T>,
    }).field,
    footer: useController({
      control,
      name: PART_FIELDS.footer.component as Path<T>,
    }).field,
    noFooter: useController({
      control,
      name: PART_FIELDS.footer.none as Path<T>,
    }).field,
  };
  const { state, stale, retry } = usePageChoices(stored);
  const write = (next: PartsWrite) => {
    for (const [name, value] of Object.entries(next)) {
      fields[name as keyof PartsWrite].onChange(value);
    }
  };
  return (
    <PagePartRows
      stored={stored}
      choices={state.kind === "ready" ? state.choices : undefined}
      pending={state.kind === "pending"}
      stale={stale}
      failed={state.kind === "failed" ? retry : undefined}
      // A save the server refused for the page's set, such as one being
      // removed: the set's field is hidden, so the rows say why.
      refused={layout.fieldState.error?.message}
      disabled={disabled || state.kind === "forbidden"}
      write={write}
    />
  );
}

/**
 * "Use another header on this page" (or footer), for the card of a header
 * selected on the canvas: the page's own Header (or Footer) row's list,
 * written through the page's form, which the builder sits inside. Nothing
 * outside a page's form, or where the page can't be changed now.
 */
/**
 * Whether the selected header's card may offer the page's own choice: the
 * card sits inside a page's form, and the page can be changed now. Where it
 * can't, the card keeps saying where a page chooses its header.
 */
export function useMayOfferAnotherPart(): boolean {
  const form =
    useFormContext<FieldValues>() as UseFormReturn<FieldValues> | null;
  const held = useDocumentField(TITLE_FIELD)?.writable === false;
  const isPage = useIsPageForm();
  return form !== null && !held && isPage;
}

export function UseAnotherPartOnPage({
  part,
}: {
  part: PagePart;
}): JSX.Element | null {
  const form =
    useFormContext<FieldValues>() as UseFormReturn<FieldValues> | null;
  const held = useDocumentField(TITLE_FIELD)?.writable === false;
  if (form === null || held) return null;
  return <PartOffer part={part} form={form} />;
}

function PartOffer({
  part,
  form,
}: {
  part: PagePart;
  form: UseFormReturn<FieldValues>;
}): JSX.Element | null {
  const stored = useStoredLayout(form.control);
  const { state, stale } = usePageChoices(stored);
  const write = useCallback(
    (next: PartsWrite) => {
      for (const [name, value] of Object.entries(next)) {
        form.setValue(name, value, { shouldDirty: true });
      }
    },
    [form]
  );
  const menu = usePartMenu(
    part,
    stored ?? SINGLE_FOLLOWS_DEFAULT,
    stored !== undefined && state.kind === "ready" ? state.choices : undefined,
    write,
    stale
  );
  if (stored === undefined) return null;
  return <UseAnotherPart part={part} menu={menu} />;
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
  const { state, stale, retry } = usePageChoices(stored);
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
