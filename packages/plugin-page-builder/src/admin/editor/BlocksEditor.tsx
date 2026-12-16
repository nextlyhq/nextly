"use client";

/**
 * The page builder editor, mounted over the entry form while it is open.
 *
 * Composed from parts, each in a module of its own: mounting the editor
 * (`use-editor-mount`), the canvas's render inputs (`use-render-inputs`), the
 * panels (`editor-panels`) and the commit to the form (`use-host-commit`); and
 * what fills the shell's slots from them: the top bar (`editor-top-bar`), the
 * inspector (`editor-inspector`, with its services in `editor-services`), the
 * canvas region (`editor-canvas-region`), Settings (`editor-settings`) and the
 * strip above the canvas and "Preview as visitor" (`editor-conditions`),
 * all reading one view (`editor-view`). This module puts them into the
 * shell.
 *
 * @module @nextlyhq/plugin-page-builder/admin/editor/BlocksEditor
 */
import {
  isPlainRecord,
  type BlockDocument,
  type DocumentKind,
} from "@nextlyhq/blocks-engine";
import {
  BlockKeyboardActions,
  BuilderShell,
  useConditionsUnchecked,
  CanvasFrameProvider,
  InsertUsageContext,
  OnboardingChecklist,
  RecentColoursStore,
  RegionEditingBar,
  regionEscape,
  selectionAnchor,
  SelectionBreadcrumb,
  VisitorUnreadableProvider,
} from "@nextlyhq/builder/shell";
import { useDocumentIdentity } from "@nextlyhq/plugin-sdk/admin";
import { useCallback, useEffect, useMemo, useState, type JSX } from "react";
import {
  useFormState,
  type Control,
  type FieldValues,
  type Path,
} from "react-hook-form";

import { ComponentActionPrompt } from "../ComponentActionPrompt";
import { ComponentFromSelectionPrompt } from "../ComponentFromSelectionPrompt";
import { useFilledDefaultNotice } from "../filled-default-notice";
import { usePageLayoutAsk } from "../page-layout";
import { SavePatternPrompt } from "../SavePatternPrompt";
import {
  SiteStyleHistoryContext,
  SiteStylePreviewContext,
} from "../site-style-client";
import { valueAtPath } from "../snapshot-merge";

import { useCanvasEntryIdentity } from "./canvas/canvas-entry";
import { listEntryCollectionOf } from "./canvas/canvas-page-context";
import { useDropKeptReadsOnSave } from "./canvas/canvas-source-check";
import { editorCanvasRegion } from "./canvas/editor-canvas-region";
import { useFramedRegions } from "./canvas/entry-frame";
import { useReveal } from "./canvas/reveal-hidden";
import {
  useBoundCanvasRender,
  useCanvasInputs,
  useSiteStyleInputs,
} from "./canvas/use-render-inputs";
import {
  drawnNodesOf,
  useFollowApplied,
  useItemsJudgedRender,
  useListsAsVisitor,
} from "./canvas/visitor-lists";
import {
  useHeldComponentSettings,
  useLeavingWithHeldSettings,
} from "./components/component-setting-hold";
import { useCopySource } from "./components/copy-source";
import {
  useComponentView,
  type ComponentView,
} from "./components/use-component-view";
import { useConditionedPage } from "./conditions/conditioned-page";
import {
  editorStrip,
  pageConditionsSourceOf,
  useAppliedConditionsSwitch,
  useConditionServices,
} from "./conditions/editor-conditions";
import { EditorColourSaving } from "./design/colour-saving";
import { EditorHiddenColours } from "./design/hidden-colours";
import { recentColoursStore } from "./design/recent-colours-store";
import {
  ConnectStyleHistoryContext,
  StyleRevisionContext,
  useSiteStyleHistory,
} from "./design/site-style-history";
import { offerableTokens } from "./design/site-style-studios";
import { UsageHereField } from "./design/usage-here";
import {
  EditorReadOnlyContext,
  readOnlyShell,
  type EditorReadOnly,
} from "./editor-read-only";
import {
  DesignHeldForRoleContext,
  useDesignHeldForRole,
  useMayChangeDesign,
} from "./editor-rights";
import type { CardVerbs, EditorView } from "./editor-view";
import { regionRefusal } from "./header-footer/region-card";
import {
  inspectedBindingsOf,
  pageInlineOf,
  useRegionEditing,
  useRegionsAsEdited,
  type RegionEditingHost,
} from "./header-footer/region-editing";
import type { SelectedRegion } from "./header-footer/selected-region";
import type { SetMode } from "./header-footer/set-regions";
import {
  SET_HAS_NO_PAGE,
  SET_TRAIL_ROOT,
  setRegionRefusal,
} from "./header-footer/set-words";
import { useTwoRegionsNotice } from "./header-footer/two-regions-notice";
import { useBlockCustomCss } from "./inspector/block-custom-css";
import { editorInspector } from "./inspector/editor-inspector";
import {
  useMediaSearchReader,
  useMediaSummaryReader,
} from "./inspector/media-summary-reader";
import type { OpenAt } from "./mount/builder-address";
import { insertCountsStoreFor } from "./mount/editor-preference-stores";
import { usePageDetailsView } from "./mount/page-details";
import { usePageHistoryView, type VersionField } from "./mount/page-history";
import { useReadBack } from "./mount/read-back";
import { documentFrom } from "./mount/stored-document";
import { useEditorMount, type EditorMount } from "./mount/use-editor-mount";
import {
  hasUnsavedWork,
  useDocumentDirty,
  useHostCommit,
  useSavePoint,
} from "./mount/use-host-commit";
import { useOpenAtSection } from "./mount/use-open-at-section";
import { usePageCheckFacts } from "./page-checks/page-check-facts";
import { usePageDataCount } from "./page-checks/page-read-meter";
import { useProvidedChecks } from "./page-checks/provided-checks";
import {
  useEditorSettings,
  usePageFacts,
} from "./page-settings/editor-settings";
import { useSettingsPlace } from "./page-settings/settings-place";
import { SettingsTabRequestContext } from "./page-settings/settings-tab-request";
import {
  EditorInsertPicker,
  editorPanelRenderer,
  manageFontsOf,
  useEditorPanels,
  type EditorPanels,
} from "./panels/editor-panels";
import { FieldAllowContext, type FieldAllow } from "./panels/field-allow";
import {
  TemplatePreviewScope,
  useDrawnTemplate,
  useTemplatePreviewState,
} from "./templates/template-preview-strip";
import { useGoToPlaces } from "./top-bar/editor-go-to";
import { EditorSearch } from "./top-bar/editor-search";
import { useEditorTopBar } from "./top-bar/editor-top-bar";

/**
 * The onboarding checklist, rendered only while it has somewhere to go:
 * passing an element the shell would position and then hide leaves an empty
 * positioner over the canvas.
 */
function editorChecklist({
  checklist,
  readOnly,
}: EditorView): React.JSX.Element | undefined {
  // Its steps are edits, so none for a page that may only be looked at.
  return checklist.visible && readOnly === undefined ? (
    <OnboardingChecklist
      steps={checklist.steps}
      onDismiss={checklist.dismiss}
    />
  ) : undefined;
}

/**
 * The editor itself, mounted only while open.
 *
 * Separate component so the hooks below — editor state, and the chrome request
 * — run only when there is an editor. Calling them from the control above would
 * ask the admin to hide its navigation for every entry form holding a blocks
 * field, open or not.
 */
interface BlocksEditorProps<TFieldValues extends FieldValues> {
  initialValue: unknown;
  /** The kinds the field accepts, so a seeded document is one it will take. */
  kinds: readonly DocumentKind[] | undefined;
  /**
   * The blocks the field accepts (`blocks.allow`), or undefined for every
   * block: the panels offer only what the field's save accepts.
   */
  allow?: FieldAllow;
  onCommit: (value: BlockDocument) => void;
  onClose: () => void;
  /**
   * Where the exit arrow goes instead of the form, and what it is called
   * there: on an entry whose collection opens in the builder, its list
   * ("Back to Pages"). Leaving the document asks first about unsaved work,
   * as any leave does; "Open as form" stays `onClose`. Absent elsewhere,
   * where the arrow is "Exit editor" and goes to the form.
   */
  back?: { label: string; go: () => void } | undefined;
  name: Path<TFieldValues>;
  control: Control<TFieldValues>;
  /**
   * The section or block to open at, as the address names it; none opens at
   * the top.
   */
  openAt?: OpenAt | undefined;
  /**
   * The field's address from the document's root, where it differs from
   * `name`: inside a repeater's row, which the address names by its saved id
   * and the form by its position. What the editor records the page under, so
   * opening it again finds the same row. `name` where absent.
   */
  address?: string | undefined;
  /**
   * Where the field sits, in words, for a field below the top level
   * (`Sections · Hero banner · Body`): said in the top bar and at the root of
   * the bottom bar, so the author knows which row's layout this is.
   */
  location?: string | undefined;
  /**
   * For a field in a repeater's row: where it sits in another copy of the
   * document's values, found by the row's id. The editor reads the field's
   * stored copy through it, since the row may stand elsewhere in the values
   * last stored than in the form.
   */
  pathIn?:
    | ((values: Record<string, unknown>) => string | undefined)
    | undefined;
  /**
   * The header & footer set whose own screen this is: the page is a
   * placeholder no edit reaches, the regions drawn around it are the set
   * form's working areas, and with nothing selected the inspector shows the
   * set's settings. Absent, the editor edits the field's page.
   */
  set?: SetMode | undefined;
  /**
   * Why the page may only be looked at, for as long as the editor is open:
   * the editor draws it with no tool that edits, marked "View only", and
   * refuses every edit. Absent, the editor edits the page.
   */
  readOnly?: EditorReadOnly | undefined;
}

export function BlocksEditor<TFieldValues extends FieldValues = FieldValues>(
  props: BlocksEditorProps<TFieldValues>
): JSX.Element {
  /*
   * A change to the site's shared styles is a step of the editor's undo
   * history. Provided from here, above the editor's own hooks, because some
   * of the style writers run in the editor component itself.
   */
  const style = useSiteStyleHistory();
  // Read once, from the document the editor opens with, as the editor reads
  // it: its kind does not change while the editor is open.
  const [isTemplate] = useState(
    () => documentFrom(props.initialValue, props.kinds).kind === "template"
  );
  return (
    // Why the page may only be looked at, read as the editor mounts.
    <EditorReadOnlyContext.Provider value={props.readOnly}>
      <SiteStyleHistoryContext.Provider value={style.history}>
        {/* Held style edits, drawn before they are stored. */}
        <SiteStylePreviewContext.Provider value={style.preview}>
          <StyleRevisionContext.Provider value={style.replay}>
            <ConnectStyleHistoryContext.Provider value={style.connect}>
              {/*
            The canvas's frame, provided above the whole editor: the canvas
            registers it here, and the inspector, the toolbar, inline editing
            and the keys outside the canvas all ask it which document and
            window the page is drawn in.
          */}
              <CanvasFrameProvider>
                {/*
                The field the editor is bound to, which the shared-style
                usage reads name, so the site's counts take this field's
                live blocks in place of its saved ones.
              */}
                <UsageHereField.Provider value={props.name}>
                  {/*
                The field's allow-list, read by the panels that offer blocks,
                components and saved sections, so nothing offered is refused
                on save.
              */}
                  <FieldAllowContext.Provider value={props.allow}>
                    {/*
                A template is drawn with an entry of the collection it names,
                chosen in the strip above its canvas: read around the editor,
                so the canvas, the inspector and the strip all read the one
                answer. Any other document is drawn as itself.
              */}
                    {isTemplate ? (
                      <TemplatePreviewScope control={props.control}>
                        <EditorBody {...props} place={fieldPlace(props)} />
                      </TemplatePreviewScope>
                    ) : (
                      <EditorBody {...props} place={fieldPlace(props)} />
                    )}
                  </FieldAllowContext.Provider>
                </UsageHereField.Provider>
              </CanvasFrameProvider>
            </ConnectStyleHistoryContext.Provider>
          </StyleRevisionContext.Provider>
        </SiteStylePreviewContext.Provider>
      </SiteStyleHistoryContext.Provider>
    </EditorReadOnlyContext.Provider>
  );
}

/**
 * `editing` for an editor that edits the page, `looking` for one open on a
 * page the person may only look at.
 */
function whileEditing<Editing, Looking>(
  readOnly: EditorReadOnly | undefined,
  editing: Editing,
  looking: Looking
): Editing | Looking {
  return readOnly === undefined ? editing : looking;
}

/**
 * The canvas's render inputs with the sources its bindings read, asked of
 * `document` as the canvas draws it: a template's with the previewed entry's
 * own blocks composed in, so a binding inside them reads its source here as
 * the published page, which composes first, reads it. Composed from the
 * entry's own read, not the seam's, which waits on this read's answer. Only
 * `document`'s own blocks are marked: the entry's are edited on the entry.
 */
function useDrawnCanvasRender(
  render: Parameters<typeof useBoundCanvasRender>[0],
  document: BlockDocument,
  regions: Parameters<typeof useBoundCanvasRender>[1]["regions"],
  locale: string | undefined,
  component: boolean,
  /** The site's page data limit, which the bindings are read under. */
  pageDataLimit: number | undefined
): ReturnType<typeof useBoundCanvasRender> {
  // Under the canvas's limits, the entry left the room its components need.
  const drawn = useDrawnTemplate(document, {
    ...render.limits,
    definitions: render.definitions,
  });
  // The shared frame drawn around an entry's own page: its bindings (the
  // entry's title on its strip, say) are read with the page's.
  const framed = useFramedRegions(regions, document.kind);
  return useBoundCanvasRender(
    render,
    { document: drawn, stored: document, regions: framed },
    locale,
    component,
    pageDataLimit
  );
}

/**
 * What the editor's search adds from: the Add panel's own sources, and the
 * place a "+" that opened Add chose, so a search row adds where the panel
 * would.
 */
function searchInsertSources(
  panels: EditorPanels
): NonNullable<React.ComponentProps<typeof EditorSearch>["insert"]> {
  return {
    components: panels.offered.components,
    componentDefinitions: panels.offered.definitions,
    // The blocks the field accepts, where it names them.
    ...(panels.palette === undefined ? {} : { definitions: panels.palette }),
    ...(panels.insertInside === undefined
      ? {}
      : { inside: panels.insertInside }),
    ...(panels.insertAfter === undefined ? {} : { after: panels.insertAfter }),
    ...(panels.insertAt === undefined ? {} : { at: panels.insertAt }),
  };
}

/**
 * The field's value as last loaded or saved: the form resets its defaults to
 * what a save stored, so the editor holds an edit to the locks against the
 * same stored copy the next save is judged against. Inside a repeater's row
 * the row is found in that copy by its id (`pathIn`), since the form may hold
 * the rows in another order; a row not stored yet has no stored copy. A hook
 * of its own so the editor's body reads one answer rather than the steps.
 */
function useStoredFieldValue<TFieldValues extends FieldValues>(
  control: Control<TFieldValues>,
  name: Path<TFieldValues>,
  pathIn: FieldPlace["pathIn"]
): unknown {
  const { defaultValues } = useFormState({ control, name });
  const storedPath = pathIn === undefined ? name : pathIn(defaultValues ?? {});
  return storedPath === undefined
    ? undefined
    : valueAtPath(defaultValues, storedPath);
}

/**
 * The bottom bar's trail, for the shell to draw. For a field below the top
 * level it starts at where the field sits, so the author reads which row's
 * layout this is; for a top-level field it starts at the page, as it always
 * has. Built here so the editor's body passes one finished element.
 */
function editorBreadcrumb(
  { editor, componentLibrary, readOnly }: EditorView,
  location: string | undefined
): React.JSX.Element {
  const componentTitle = componentLibrary.titleOf;
  return (
    <SelectionBreadcrumb
      editor={editor}
      {...(location === undefined ? {} : { rootLabel: location })}
      // Only the keys that work: a page that may only be looked at has no
      // block keys, no typing into a block and no command search.
      hints={whileEditing(
        readOnly,
        { editText: true, goUp: true, commandPalette: true },
        {}
      )}
      {...(componentTitle === undefined ? {} : { componentTitle })}
    />
  );
}

/**
 * Where the field the editor is open on sits, in one value: its address, which
 * the editor records the page under; where it sits in words, for the top bar
 * and the bottom bar; and, inside a repeater's row, how to find the row in
 * another copy of the values. Gathered so the editor's body takes one fact
 * about the field's place rather than three.
 */
interface FieldPlace {
  address: string;
  location: string | undefined;
  pathIn: ((values: Record<string, unknown>) => string | undefined) | undefined;
}

/**
 * The field's place from the editor's props: a field outside repeaters is
 * addressed by its form path, so `name` stands in for an address not given.
 */
function fieldPlace<TFieldValues extends FieldValues>(
  props: BlocksEditorProps<TFieldValues>
): FieldPlace {
  return {
    address: props.address ?? props.name,
    location: props.location,
    pathIn: props.pathIn,
  };
}

function EditorBody<TFieldValues extends FieldValues>({
  initialValue,
  kinds,
  onCommit,
  onClose,
  back,
  name,
  control,
  openAt,
  place,
  set,
}: BlocksEditorProps<TFieldValues> & { place: FieldPlace }): JSX.Element {
  // A save hands the document to the form, and the form takes the entry in
  // again from the save's answer and the read after it, each a new object
  // holding the same document. Kept as the object the editor already holds,
  // so a read that matches what is shown plans and draws nothing again.
  const readBack = useReadBack(onCommit);
  // A component setting made from a placement is held for the page's Save:
  // the canvas and the inspector draw the planned component while the page
  // binds it, and the editor's own apply keeps the stored components.
  const mount = useHeldComponentSettings(
    useEditorMount(
      readBack.kept("opened", initialValue),
      kinds,
      readBack.kept("stored", useStoredFieldValue(control, name, place.pathIn)),
      set === undefined ? undefined : SET_HAS_NO_PAGE
    )
  );
  // `editor` is the state of what is being edited: a header or footer while
  // one is edited in place, else the page. The page's own state is what is
  // saved, committed and counted as the page, whichever is being edited.
  const { editor, inline, page: pageState, editing, readOnly } = mount;

  /*
   * `hasUnsavedWork` rather than `undoDepth` alone, so an inline edit that is
   * OPEN counts. Until it commits, the typed value lives in the DOM and neither
   * the editor's history nor the form's dirty fields have moved — so a reading
   * built on those two says "nothing outstanding" while an author is midway
   * through a paragraph.
   *
   * The same answer the navigation guard reports, asked once here. The guard
   * keeps reporting only the EDITOR's half, because it tells the form about
   * work the form's own values do not contain; this composes that half with the
   * form's own dirtiness, which is what a reading of the whole document needs.
   */
  const savePoint = usePageSavePoint(pageState, mount.kept);
  const documentDirty = useDocumentDirty(
    control,
    hasUnsavedWork(pageState, inline, savePoint.savedAt)
  );

  const style = useSiteStyleInputs(mount.clientConfig);
  // Whether the canvas's lists read as a visitor: held above the canvas's
  // inputs, which read them, and set by "Preview as visitor" below.
  const listsAsVisitor = useListsAsVisitor();
  const canvas = useCanvasInputs(mount, style, listsAsVisitor.lists);
  const panels = useEditorPanels(mount, {
    control,
    canvasRoot: canvas.canvasElement,
    siteTokens: offerableTokens(
      style.canvasSiteStyle,
      style.siteStylePending,
      style.siteStyleError
    ),
    set,
  });
  // The Settings dialog's place for other plugins' tabs, for a page or a
  // design: what is being edited, and its own metadata as one undoable edit.
  const settingsPlace = useSettingsPlace(
    pageState,
    control,
    mount.initialDocument.kind,
    name
  );
  // A header or footer edited in place: the way in, the top bar's Save and
  // Publish for it, Done and its questions.
  const regionEditing = useRegionEditing({
    editing,
    inline,
    definitions: mount.componentLibrary.definitions,
    cards: panels.regionCards,
    selection: panels.selectedRegion.selection,
    canvas: canvas.canvasElement,
    requestLayers: () => panels.requestPanel("layers"),
    page: {
      rereadRegions: panels.rereadRegions,
      // A setting made on a placement in the header is made by its Save.
      writeHeldSettings: mount.writeHeldSettings,
    },
  });
  const { done, publishOffer, removalHold } = useHostCommit({
    name,
    address: place.address,
    control,
    editor: pageState,
    // The page's own typing: a passage open in a header edited in place is
    // the header's, never handed over as the page.
    inline: pageInlineOf(regionEditing.area, inline),
    onCommit: readBack.handOver,
    onClose,
    savePoint,
    // The count the removal dialog says now; the hold keeps it as it stood
    // when each field was removed.
    removalReach: () => mount.componentFacts?.reach,
    // A header edited in place holding work not saved: the leave guard asks
    // about it as it asks about the page's.
    otherUnsavedWork: regionEditing.dirty,
    // A tab's text still being typed, made before the document is stored.
    ...(settingsPlace === null ? {} : { flushHeld: settingsPlace.flushHeld }),
  });

  const page = usePageFacts(control);
  // A component's own view, and the way into one from a placement: its
  // banner, which says how far a change reaches, and "Edit component".
  const componentView = useComponentView({
    initialDocument: mount.initialDocument,
    editor: pageState,
    componentLibrary: mount.componentLibrary,
    fieldName: name,
    componentFacts: mount.componentFacts,
    // Said by the banner's Back in the view a placement here opens.
    here: page.title,
    inline,
    // The site's styles as the inspector reads them, which the canvas's
    // compile context does not carry: it draws them through the site sheet.
    library: style.classes.library,
  });
  // The canvas's render inputs with the sources its bindings read, asked of
  // the tree the canvas draws (in a component's view, the open variant's)
  // and of the Layout regions drawn around it, together: a header edited in
  // place, as it is edited.
  const boundRegions = useRegionsAsEdited(panels.canvasRegions, editing);
  const { canvasRender, visitorUnreadable } = useDrawnCanvasRender(
    canvas.canvasRender,
    componentView.preview.document,
    boundRegions,
    mount.locale,
    mount.initialDocument.kind === "component",
    canvas.pageDataLimit
  );
  // A component published as the first header or footer: said once.
  useFilledDefaultNotice(mount.initialDocument.kind);
  // The "Part of" toast offers the same Edit component the panel does.
  useOfferedEditComponent(
    mount.offerEditComponent,
    componentView.onEditComponent
  );
  // What the verbs provider shares for the card's menu; `undefined` until it
  // mounts, when the menu offers Rename and Lock alone.
  const [cardVerbs, setCardVerbs] = useState<CardVerbs>(undefined);

  // Shared styles on a block: the Style tab's target and "Save as shared
  // style…", from the same class surface the canvas compiles from.
  const { sharedStyle } = canvas;
  // The page's title, for the canvas frame's accessible name.
  const pageTitle = page.title;
  // Over the document the canvas draws: in a component's view, the open
  // variant's.
  const reveal = useReveal(
    componentView.preview.document,
    pageState.selection.ids,
    canvas.canvasRender.styleContext.breakpoints,
    canvas.editedBreakpoint
  );
  // A stored image's name and picture in the inspector, read as the canvas
  // reads it.
  const readMedia = useMediaSummaryReader();
  // The library's images by name, for an image binding's Fallback picker.
  const searchMedia = useMediaSearchReader();
  // The entry the canvas is drawn as: the document's own, or the entry a
  // template is previewed with, whose collection the inspector judges by.
  const identity = useCanvasEntryIdentity();
  // The document itself, which the inspector's unbind is planned against.
  const editedDocument = useDocumentIdentity();
  const isComponentDocument =
    isPlainRecord(mount.initialDocument) &&
    mount.initialDocument.kind === "component";
  const entryCollection = listEntryCollectionOf(
    identity,
    mount.initialDocument
  );
  // The Previewing strip, for a template only.
  const templatePreview = useTemplatePreviewState();
  // The conditioned blocks the page can't check, badged in red on the canvas,
  // judged with the collections the inspector lists, in this language.
  const conditionServices = useConditionServices(
    mount.locale,
    mount.userId,
    entryCollection
  );
  // The page as the canvas draws it, the previewed entry's blocks composed
  // in once: what its conditions are badged on, judged on and applied to.
  const conditioned = useConditionedPage(
    reveal.document,
    templatePreview,
    canvas.canvasRender.limits,
    // The placed components, whose expansion the entry leaves room for.
    canvas.canvasRender.definitions
  );
  const conditionsUnchecked = useConditionsUnchecked(
    conditioned.composed,
    conditionServices,
    // The limits the canvas draws and the save surveys under.
    canvas.canvasRender.limits,
    // The placed components' definitions, whose own conditions are judged
    // in the tree the canvas composes.
    canvas.canvasRender.definitions
  );
  // "Preview as visitor", which applies the conditions for the entry a
  // template is previewed with, or for the page: the author's own, for this
  // session, never saved.
  const conditions = useAppliedConditionsSwitch(
    conditioned,
    templatePreview,
    mount.initialDocument.kind,
    pageConditionsSourceOf(
      templatePreview,
      mount.initialDocument.kind,
      identity,
      mount.locale
    ),
    {
      services: conditionServices,
      componentTitle: mount.componentLibrary.titleOf,
      // Every block the canvas draws, under the limits it draws with.
      limits: canvas.canvasRender.limits,
      // The placed components, whose own conditioned blocks go unchecked.
      definitions: canvas.canvasRender.definitions,
      // The regions of the page's Layout, whose conditioned blocks go
      // unchecked too.
      regions: panels.canvasRegions,
      // The site's zone, as the canvas's bindings read it, for a date a
      // condition compares by day.
      timeZone: canvasRender.bindings.timeZone,
      // Once the lists read as a visitor, a list item's block is judged for
      // each item the canvas draws.
      itemsJudged: listsAsVisitor.visitor !== undefined,
    }
  );
  // The blocks the canvas draws while the conditions are applied: the page
  // as they leave it, and the regions of its Layout, whose lists read as a
  // visitor too, each as the renderer prepares it, so a list inside a placed
  // component is found by the id it is drawn with.
  // The page with its components judged for the entry, as the canvas draws
  // it; the regions of the Layout as they are drawn, unjudged.
  const appliedNow = conditions.applied;
  const regions = panels.canvasRegions;
  const visitorDrawn = useMemo(
    () =>
      appliedNow === undefined
        ? undefined
        : [
            ...drawnNodesOf(
              appliedNow.document,
              canvasRender,
              canvasRender.definitions,
              appliedNow.entryJudgement
            ),
            ...(regions ?? []).flatMap(region =>
              drawnNodesOf(region.document, canvasRender, region.definitions)
            ),
          ],
    [appliedNow, regions, canvasRender]
  );
  useFollowApplied(listsAsVisitor, visitorDrawn);
  const shownRender = useItemsJudgedRender(
    canvasRender,
    listsAsVisitor.visitor !== undefined && conditions.applied !== undefined,
    {
      services: conditionServices,
      componentTitle: mount.componentLibrary.titleOf,
      timeZone: canvasRender.bindings.timeZone,
    }
  );
  // Custom CSS for one block, only for a person who may change site code
  // and whose role may edit code.
  const blockCustomCss = useBlockCustomCss(mount.allowedEdits);
  const view: EditorView = {
    ...mount,
    set,
    regionEditing,
    ...style,
    ...canvas,
    ...panels,
    canvasRender: shownRender,
    visitorUnreadable,
    blockCustomCss,
    documentDirty,
    pageTitle,
    componentView,
    layerVerbs: cardVerbs,
    reveal,
    readMedia,
    searchMedia,
    preview: componentView.preview,
    // The stored document's kind too: a component's lists relate to the
    // entries of the pages placing it, as its save judges them.
    // A component has no entry of its own: its bindings read each placing
    // page's, so the picker lists no entry for it and it plans no unbind of
    // one, as its lists and its save already judge it. So with a header
    // edited in place; the canvas is still drawn as the page's entry.
    ...inspectedBindingsOf(regionEditing.area, {
      entryCollection,
      bindingEntry: isComponentDocument ? null : identity,
      editedDocument: isComponentDocument ? null : editedDocument,
    }),
    canvasEntry: identity,
    conditionsUnchecked,
    conditionsApplied: conditions.applied,
    composedDocument: conditions.composed,
    conditionsShownLabel: `Shown for this ${conditions.noun}`,
  };
  // The page's data, counted once for the top bar's meter and Page
  // settings' line.
  const pageData = usePageDataCount({
    counts: mount.initialDocument.kind === "page",
    editor: pageState,
    drawnWith: view.canvasRender,
    regions: view.canvasRegions,
    componentTitle: view.componentLibrary.titleOf,
    // The limit the canvas draws under, read once for both.
    cap: view.pageDataLimit,
  });
  useOpenAtSection({
    sectionId: openAt?.sectionId,
    blockId: openAt?.blockId,
    pick: openAt?.pick,
    editor: pageState,
    canvas: canvas.canvasElement,
    requestPanel: panels.requestPanel,
  });
  // The editor's one way out, for the exit arrow and the palette alike: the
  // list on an entry whose collection opens in the builder, else the form;
  // while a header is edited, after Done has asked about its changes. To the
  // form, past each held component setting written first.
  const toForm = useLeavingWithHeldSettings(mount.writeHeldSettings, done);
  const leave = regionLeave(regionEditing, back?.go ?? toForm);
  const openAsForm = regionLeave(regionEditing, toForm);
  const {
    notices,
    componentLibrary,
    savePattern,
    mayCreatePattern,
    makeComponent,
    componentVerbs,
    availablePanels,
    openPanelRequest,
    setZoom,
    appliedScale,
    deviceRequest,
    setChosenDevice,
  } = view;
  // Page settings' doors: a page's Details, and Settings opened at a tab.
  // With the page's History placed in them: the list in the right panel, a
  // chosen version over the canvas, and both beside Details.
  const versionField = useMemo<VersionField>(
    () => ({
      name,
      pathIn: place.pathIn,
      kinds,
    }),
    [name, place.pathIn, kinds]
  );
  const views = usePageHistoryView(
    usePageDetailsView(mount, set, settingsPlace, view),
    versionField
  );
  const { settingsTabs } = views;
  // The site's Settings, asked for on a tab, where the editor draws them: a
  // set's own screen draws none (below).
  const siteAsk = set === undefined ? settingsTabs.askSite : undefined;
  // The command search's "Go to" places, the site's Settings on Screen
  // sizes among them.
  const goTo = useGoToPlaces(view, siteAsk);
  // "Manage fonts…", from Design and the inspector alike: the site's
  // Settings on Fonts for those its Fonts tab is shown to, and the
  // read-only Fonts screen over Design for those who may only read it.
  const mayChangeDesign = useMayChangeDesign();
  // Why Design is read-only for the person's role, for the panel to say.
  const designHeld = useDesignHeldForRole();
  const manageFonts = useMemo(
    () => manageFontsOf(panels.requestPanel, siteAsk, mayChangeDesign),
    [panels.requestPanel, siteAsk, mayChangeDesign]
  );
  // The stored entry this field's document is, which Save as section and
  // Turn into component name, so the CSS it holds is no change to either.
  const copySource = useCopySource(place.address);
  const { pageChecks, twoRegions, pageFacts } = usePageChecking({
    view,
    mount,
    control,
    field: place.address,
    applied: conditions.applied,
    pageData,
    settingsClosed: settingsTabs.closed,
  });

  // Its columns are handed the same values while only the selection moves,
  // so a selection draws none of it again.
  const topBar = useEditorTopBar(view, {
    title: page.title,
    // Recorded by its address, so the recent page opens the same row after
    // the rows are reordered.
    field: place.address,
    location: place.location,
    canvas: canvas.canvasElement,
    // "Preview as visitor", in Preview's menu.
    visitor: conditions.visitor,
    pageChecks,
    pageFacts,
    openSettingsTab: settingsTabs.ask,
    pageData,
    // The form, in the ⋯ menu: the same leave as the exit to the form, so it
    // is offered exactly where that is.
    openAsForm: shellExit(componentView, openAsForm),
  });

  // One function while what Page settings shows is the same, so a selection
  // draws none of it again.
  const renderSettings = useEditorSettings(view, page, settingsPlace, {
    kind: mount.initialDocument.kind,
    fieldName: name,
    control: control as unknown as Control<FieldValues>,
    // At the bottom of Page settings, as in the ⋯ menu.
    openAsForm: shellExit(componentView, openAsForm),
    details: views.details,
  });

  return (
    // Fills the view's area, under the admin's lock and recovery notices for
    // this document, rather than covering the window over them. A component's
    // own view carries its banner above the editor.
    <SettingsTabRequestContext.Provider value={settingsTabs}>
      <EditorFrame
        banner={componentView.banner}
        userId={mount.userId}
        view={view}
      >
        {/* The bound props a visitor will not see, for the inspector's note
          under each; the canvas's badges are handed the same answer. */}
        <VisitorUnreadableProvider value={view.visitorUnreadable}>
          <DesignHeldForRoleContext.Provider value={designHeld}>
            <BuilderShell
              notices={notices}
              {...readOnlyShell(readOnly, openAsForm)}
              // The kinds of change the person's role lets them make: the
              // shell holds every control making another, with the reason.
              allowedEdits={mount.allowedEdits}
              onExit={shellExit(componentView, leave)}
              exitLabel={back?.label}
              // The signed-in author's own preferences, not the browser's.
              store={mount.preferenceStore}
              availablePanels={availablePanels}
              // Forces the insert panel open from the empty-container appender,
              // which lives on the canvas below rather than beside the rail that
              // normally opens a panel.
              openPanelRequest={openPanelRequest}
              onZoomChange={setZoom}
              // The device being edited: chosen here, held and stored by the shell,
              // and reported back so the canvas and the inspector follow it.
              editingBreakpointRequest={deviceRequest}
              onEditingBreakpointChange={setChosenDevice}
              appliedScale={appliedScale}
              {...views.shell}
              // Whether the page is live, which the admin's own chrome would have
              // shown had this editor not asked for it to be hidden. `undoDepth` is
              // the editor's OWN dirty signal: the form's is false for as long as the
              // editor is open, because the document is committed on the way out.
              // The title is the top bar's switcher, so the shell draws none.
              {...topBar}
              // Pinned above the canvas: a template's entry it is drawn with, and
              // the visitor's view while it is on.
              // While a header is edited, its bar in the two-headers notice's
              // place; the bar's live region is drawn always, so entering and
              // leaving are announced.
              canvasStrip={editorStrip(
                templatePreview,
                conditions,
                regionStrip(regionEditing, editing, twoRegions)
              )}
              openSettingsRequest={view.pages.settingsRequest}
              // A set's screen has no page, so no Page settings: its own
              // settings are the inspector's with nothing selected.
              {...(set === undefined
                ? whileEditing(readOnly, { renderSettings }, {})
                : {})}
              // The shell owns the region; this fills it. Rendered unconditionally
              // rather than only when something is selected, because with nothing
              // selected the panel shows the document's own settings: a region
              // that appears and disappears with the selection makes the canvas
              // resize on every click.
              // The policy travels with the panel because the Style tab judges a
              // written value at the keystroke and has to reach the same verdict the
              // published compiler will.
              //
              // The tokens travel with it for the same reason one step further: a
              // colour control offers the site's tokens and resolves a stored
              // reference to the name an author currently reads, and `policy.tokens`
              // cannot serve either — a `TokenLookup` answers ABOUT a name the caller
              // already holds and cannot enumerate one. This is the MERGED set the
              // canvas compiles with, so the picker offers exactly the tokens the
              // page will resolve.
              inspector={views.inspector(
                editorInspector(
                  { ...view, manageFonts },
                  cardVerbs,
                  sharedStyle.host,
                  {
                    control,
                    page,
                    pageData,
                    place: settingsPlace,
                  }
                )
              )}
              // Switched on the panel id rather than rendering the inserter for
              // whatever the rail reports open. The shell asks for the panel it
              // opened, and a renderer ignoring that argument would draw the inserter
              // under every heading the moment a second panel is listed above.
              // The trail sits in the bottom bar, which the shell owns. Passed as a
              // slot rather than rendered beside the canvas so it cannot overlap the
              // page an author is editing.
              // The hint names Enter, Escape and the palette's key because this
              // editor binds all three: inline editing and the block keyboard
              // actions below, and the palette it mounts.
              breadcrumb={editorBreadcrumb(
                view,
                // On a set's screen the trail starts at the set, not a page.
                set === undefined ? place.location : SET_TRAIL_ROOT
              )}
              checklist={editorChecklist(view)}
              renderPanel={editorPanelRenderer({ ...view, manageFonts })}
            >
              {/*
          Inside the shell, which is what provides the shortcut context — a
          caller rendering the shell is outside it and cannot register bindings.
          It draws the live region and publishes the structural verbs to what it
          wraps, which is how the toolbar presses exactly what the keys press.
        */}
              <BlockKeyboardActions
                editor={editor}
                enabled={whileEditing(readOnly, views.canvasKeys, false)}
                // Esc with no block selected clears a selected header or footer,
                // or else leaves a look edited on its own.
                // Esc with nothing selected, and a selected header or footer's
                // Delete; inside a header edited in place, Esc is Done.
                {...regionKeys(regionEditing, editing, panels, set)}
                onEditText={componentView.preview.onEditText}
                onSaveAsPattern={savePattern.open}
                /*
            The same map the canvas draws with, so a keyboard move of an
            instance is judged by the roots it draws — as its drop is — rather
            than by the instance node's own type, which the nesting rule
            restricts nowhere.
          */
                definitions={componentLibrary.definitions}
                /*
            Whether the author holds the grant the save is judged by, asked of
            the server because only it knows the RESOLVED collection: a site may
            rename it, and the browser knows the declared name alone. Passed
            here rather than read inside the builder for the same reason
            `onSaveAsPattern` is passed — the collection a pattern goes in is
            this plugin's business, not the canvas's.
          */
                mayCreatePattern={mayCreatePattern}
                components={componentVerbs}
                // "Save as shared style…", offered by every block menu.
                sharedStyles={sharedStyle.verb}
                // Opening a placed component in its own view: the host's, since it
                // knows the view's address and whether this author may update
                // components. Absent, no surface offers it.
                onEditComponent={componentView.onEditComponent}
                onShareVerbs={setCardVerbs}
                // "/" opens the in-place picker beside the selected block, or at
                // the end of the page, adding by the placement rule.
                onAddBlockHere={addBlockHere(
                  panels,
                  editor,
                  canvas.canvasElement
                )}
              >
                {/*
            Inside the verbs provider, which is what lets the palette run
            exactly what the keystrokes and the toolbar run.

            `onExit` is the SAME handler the shell's exit button gets, so
            leaving through the palette goes where the button goes (the form,
            or the list on an entry that opens in the builder) and commits or
            asks exactly as leaving through the button does. Passing a different one — or omitting it
            while the button exists — would give the editor two ways out that
            behave differently.
          */}
                <EditorSearch
                  editor={editor}
                  onExit={leave}
                  canvas={canvas.canvasElement}
                  // The Add panel's own sources, so search offers what it offers.
                  insert={searchInsertSources(panels)}
                  componentTitle={componentLibrary.titleOf}
                  goTo={goTo}
                  open={panels.search.open}
                  onOpenChange={panels.search.setOpen}
                />
                {/* Inside the shell, so it is drawn on the panel surface over the
                canvas, and inside the verbs provider beside the search. */}
                <EditorInsertPicker
                  panels={panels}
                  editor={editor}
                  onEditText={componentView.preview.onEditText}
                />
                {editorCanvasRegion(view)}
                {/*
            Rendered inside the verbs provider so the form and the button that
            opens it are one feature rather than two that have to be kept in
            step. The dialog is CONTROLLED from here because the verb that opens
            it belongs to the same chain as every other block verb — a form that
            owned its own trigger would be reachable from one surface and not
            from the palette, the context menu or a keystroke.
          */}
                <SavePatternPrompt
                  document={savePattern.document}
                  // The stored entry the document is, so CSS it holds is no
                  // change to the saved section.
                  source={copySource}
                  selectedIds={editor.selection.ids}
                  onClose={savePattern.close}
                  returnFocusTo={savePattern.returnFocusTo}
                  // As for a new component: the saved section keeps the
                  // selection's bindings, so a held setting is written first.
                  beforeSave={mount.writeHeldSettings}
                  // A refusal takes its binding off this, not off the snapshot,
                  // so a retry stores it.
                  currentDocument={() => editor.document}
                />
                <ComponentFromSelectionPrompt
                  request={makeComponent.request}
                  // As for a saved section: the stored entry the document is.
                  source={copySource}
                  editor={editor}
                  library={componentLibrary}
                  onClose={makeComponent.close}
                  returnFocusTo={makeComponent.returnFocusTo}
                  // A held setting the selection binds is written first: the
                  // new component keeps the binding, and the page, past a
                  // convert, no placement holding the setting.
                  beforeCreate={mount.writeHeldSettings}
                  // A refusal takes its binding off this, not off the request,
                  // so the form takes it in the request's place.
                  currentDocument={() => editor.document}
                />
                <ComponentActionPrompt
                  request={makeComponent.request}
                  editor={editor}
                  library={componentLibrary}
                  onClose={makeComponent.close}
                  returnFocusTo={makeComponent.returnFocusTo}
                />
                {publishOffer}
                {removalHold}
                {regionEditing.dialogs}
                {sharedStyle.dialog}
              </BlockKeyboardActions>
            </BuilderShell>
          </DesignHeldForRoleContext.Provider>
        </VisitorUnreadableProvider>
      </EditorFrame>
    </SettingsTabRequestContext.Provider>
  );
}

/**
 * What Escape with no block selected runs: clear the header or footer
 * selected, the innermost thing, or else leave a look edited on its own.
 */
function escapeWithoutSelection(
  panels: Pick<EditorPanels, "selectedRegion" | "lookEditing">
): () => void {
  const { selection } = panels.selectedRegion;
  return selection.area === null ? panels.lookEditing.exit : selection.clear;
}

/** What the block keys are told of a selected header or footer. */
function selectedRegionKeys(
  region: SelectedRegion,
  set: SetMode | undefined
): {
  selectedRegion?: { readonly refusal: string };
} {
  const area = region.selection.area;
  if (area === null) return {};
  // On a set's own screen, the header is the set's to change, not a page's;
  // on a Single, which always shows the default, the list of sets'.
  const refusal =
    set === undefined
      ? regionRefusal(area, { single: region.card?.single === true })
      : setRegionRefusal(area);
  return { selectedRegion: { refusal } };
}

/**
 * What "/" runs: the in-place picker opened beside the selected block, or at
 * the end of the page, placing by the rule.
 */
function addBlockHere(
  panels: EditorPanels,
  editor: EditorMount["editor"],
  canvas: HTMLElement | null
): () => void {
  return () =>
    panels.insertPicker.open(
      { kind: "rule" },
      selectionAnchor(canvas, editor.document, editor.selectedId)
    );
}

/**
 * What Page checks reads, and the notice about a page showing two headers:
 * each of the page, so of its own state (`mount.page`) even while a header
 * is edited in place, when `mount.editor` is the header's and Page checks
 * would otherwise judge the header.
 */
function usePageChecking<TFieldValues extends FieldValues>({
  view,
  mount,
  control,
  field,
  applied,
  pageData,
  settingsClosed,
}: {
  view: EditorView;
  mount: EditorMount;
  control: Control<TFieldValues>;
  field: string;
  applied: Parameters<typeof usePageCheckFacts>[0]["applied"];
  pageData: Parameters<typeof usePageCheckFacts>[0]["pageData"];
  settingsClosed: Parameters<typeof useProvidedChecks>[0]["settingsClosed"];
}): {
  pageChecks: ReturnType<typeof useProvidedChecks>;
  twoRegions: ReturnType<typeof useTwoRegionsNotice>;
  pageFacts: ReturnType<typeof usePageCheckFacts>;
} {
  const { page } = mount;
  // The Page checks count's checks: the builder's own and other plugins',
  // asked again after each save and each time Page settings closes.
  const pageChecks = useProvidedChecks({
    page: view.pages.currentPage,
    document: page.document,
    locale: mount.locale,
    settingsClosed,
  });
  const { clear } = view.selectedRegion.selection;
  const { exit } = view.lookEditing;
  const leaveSelection = useCallback(() => {
    clear();
    exit();
  }, [clear, exit]);
  // A page showing the set's header and a header block of its own, pointed
  // out above the canvas; the same for footers.
  const twoRegions = useTwoRegionsNotice({
    editor: page,
    applied,
    regionCards: view.regionCards,
    areaOf: mount.componentLibrary.areaOf,
    currentPage: view.pages.currentPage,
    userId: mount.userId,
    leaveSelection,
  });
  // The Layout the page names, which Page checks asks about as Publish does.
  const layout = usePageLayoutAsk(control);
  // What Page checks reads of the page beyond its document: the bindings,
  // data count, unpublished parts and doubled header the editor already has.
  const pageFacts = usePageCheckFacts({
    field,
    document: page.document,
    applied,
    regionCards: view.regionCards,
    areaOf: mount.componentLibrary.areaOf,
    currentPage: view.pages.currentPage,
    pageData,
    layout,
    // The header's and footer's menus are checked with the page's.
    regions: view.canvasRegions,
    // A Menu inside a component the page places is read as the checks draw it.
    definitions: view.canvasRender.definitions,
    locale: mount.locale,
  });
  // Its "Change in Page settings" edits the page, so none for a page that may
  // only be looked at.
  return {
    pageChecks,
    twoRegions: whileEditing(mount.readOnly, twoRegions, undefined),
    pageFacts,
  };
}

/**
 * Where the page's history stood at its last store, and, on each store, what
 * the canvas kept dropped at once: the page's own entry is among what it
 * reads.
 */
function usePageSavePoint(
  page: EditorMount["page"],
  kept: EditorMount["kept"]
): ReturnType<typeof useSavePoint> {
  // Started where a history kept across the read-only page left it, and
  // kept with that history as the editor leaves.
  const savePoint = useSavePoint(page, kept.savedAt);
  kept.report(savePoint.savedAt);
  useDropKeptReadsOnSave();
  return savePoint;
}

/**
 * The strip's notices about the page: the two-headers notice, or, while a
 * header or footer is edited in place, its bar in that place. The bar's
 * live region is drawn always, so entering and leaving are announced.
 */
function regionStrip(
  region: Pick<RegionEditingHost, "area" | "done">,
  editing: EditorMount["editing"],
  twoRegions: React.JSX.Element | undefined
): React.JSX.Element {
  return (
    <>
      {region.area === undefined ? twoRegions : null}
      <RegionEditingBar editing={editing} onDone={region.done} />
    </>
  );
}

/**
 * What the block keys are told of the regions: Esc with nothing selected
 * clears a selected header or footer (or leaves a look edited on its own),
 * and is Done inside one edited in place; Delete on a selected one removes
 * nothing and says where it is changed, and is not refused while it is
 * edited, when its own blocks are selected instead.
 */
function regionKeys(
  region: Pick<RegionEditingHost, "area" | "done">,
  editing: EditorMount["editing"],
  panels: Pick<EditorPanels, "selectedRegion" | "lookEditing">,
  set: SetMode | undefined
): {
  onEscapeWithoutSelection: () => void;
  selectedRegion?: { readonly refusal: string };
} {
  const onEscapeWithoutSelection = regionEscape(editing, {
    done: region.done,
    otherwise: escapeWithoutSelection(panels),
  });
  return region.area === undefined
    ? {
        onEscapeWithoutSelection,
        ...selectedRegionKeys(panels.selectedRegion, set),
      }
    : { onEscapeWithoutSelection };
}

/**
 * A way out of the editor that, while a header or footer is edited in place,
 * first leaves it as Done does, asking about unsaved changes.
 */
function regionLeave(
  region: Pick<RegionEditingHost, "area" | "leaveThen">,
  leave: () => void
): () => void {
  return region.area === undefined ? leave : () => region.leaveThen(leave);
}

/**
 * The shell's exit arrow: withheld while the component banner offers its
 * Back, so the view has one way back rather than two arrows going to two
 * places. Leaving through search still commits, as the exit always did. The
 * ⋯ menu's "Open as form" follows the same rule.
 */
function shellExit(
  view: Pick<ComponentView, "offersBack">,
  leave: () => void
): (() => void) | undefined {
  return view.offersBack ? undefined : leave;
}

/**
 * The editor's area: the whole of it for a page, and under the banner for a
 * component's own view, so the banner takes its height and the shell the rest.
 * The author's Recent colours are provided here, around the whole editor, so
 * the Design panel's colour pickers and the inspector's read one list; the
 * built-in colours the site hides, which every one of them leaves out; and
 * where a block's picker stores a colour saved as one of the site's.
 */
function EditorFrame({
  banner,
  userId,
  view,
  children,
}: {
  banner: React.ReactNode;
  /** The signed-in author, whose Recent colours these are. */
  userId: string | null;
  /** The editor's view, which the hidden colours are read from. */
  view: React.ComponentProps<typeof EditorHiddenColours>["view"];
  children: React.ReactNode;
}): React.JSX.Element {
  const recentColours = useMemo(() => recentColoursStore(userId), [userId]);
  // The author's insert counts, which the in-place picker's six are read from
  // and every insert adds to.
  const insertCounts = useMemo(() => insertCountsStoreFor(userId), [userId]);
  const body = (
    <RecentColoursStore.Provider value={recentColours}>
      <InsertUsageContext.Provider value={insertCounts}>
        <EditorHiddenColours view={view}>
          <EditorColourSaving view={view}>{children}</EditorColourSaving>
        </EditorHiddenColours>
      </InsertUsageContext.Provider>
    </RecentColoursStore.Provider>
  );
  if (banner === null) {
    return <div className="nx-pb-editor-frame">{body}</div>;
  }
  return (
    <div className="nx-pb-editor-frame nx-pb-editor-frame--column">
      {banner}
      <div className="nx-pb-editor-frame__body">{body}</div>
    </div>
  );
}

/**
 * Hand the "Part of" toast the component opener the view built, so its Edit
 * component action opens what the panel's button does.
 */
function useOfferedEditComponent(
  offer: EditorMount["offerEditComponent"],
  open: ComponentView["onEditComponent"]
): void {
  useEffect(() => {
    offer(open);
  }, [offer, open]);
}
