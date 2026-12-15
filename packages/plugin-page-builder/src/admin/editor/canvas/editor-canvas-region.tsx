"use client";

/**
 * The editor's canvas region: the page drawn in its frame with the marks and
 * controls over it, or what stands in its place while a read the canvas needs
 * is still coming or has failed.
 *
 * @module @nextlyhq/plugin-page-builder/admin/editor/canvas/editor-canvas-region
 */
import { componentUsageIn, type RegionArea } from "@nextlyhq/blocks-engine";
import { blockNameOf } from "@nextlyhq/builder";
import {
  AccordionAddQuestion,
  LightTextHint,
  BlockContextMenu,
  Canvas,
  type CanvasEditingRegion,
  canvasEditingOf,
  CanvasFrame,
  CanvasMarks,
  InsertionLine,
  DropIndicator,
  DropRefusal,
  elementAnchor,
  EmbedStates,
  EmptyContainerAppenders,
  RegionEditingScrim,
  RepairNotice,
  replaceWithRichTextBody,
  SpacingOverlay,
  VisitorUnreadableBadges,
} from "@nextlyhq/builder/shell";
import { Button } from "@nextlyhq/ui";

import { siteSheet } from "../../../site-style";
import { loopCollectionsIn } from "../../loop-collections-client";
import { canvasNamedQueriesIn } from "../../named-queries-client";
import type { LibraryReadState } from "../../pattern-library-client";
import type { EditorView } from "../editor-view";
import { DoubleHeaderNotice } from "../header-footer/double-header-notice";
import { EmptyRegionBandsOverlay } from "../header-footer/empty-region-bands";
import { PAGE_PLACEHOLDER_WORDS } from "../header-footer/set-words";
import { viewServices } from "../inspector/editor-services";
import {
  TemplateTextHint,
  typedValueOf,
} from "../templates/template-preview-strip";

import { CanvasBlockToolbar } from "./canvas-block-toolbar";
import { CanvasFirstAddChoosers } from "./canvas-first-add-choosers";
import { CanvasFormStates } from "./canvas-form-states";
import { CanvasImageStates } from "./canvas-image-states";
import { previewedCanvas } from "./canvas-preview-mode";
import { EntryFramed } from "./entry-frame";
import { CanvasLoading, SiteLayoutNote } from "./site-canvas";
import { findSitePagesIn } from "./site-pages-client";
import { EditorPageInserters } from "./starter-pages-client";

/**
 * What stands where the canvas will be, while a read it cannot draw without is
 * still coming or has failed.
 *
 * The site's style gates the canvas in both states: without the sheet the page
 * draws a plausible design the site does not have, and a failed read is fixed
 * by reloading. The component read gates it only while PENDING — long enough
 * to keep every instance from flashing as could-not-be-loaded and re-laying
 * out when the read lands. A FAILED component read must not gate it: the
 * route refuses a role that may edit pages but not read components, and a
 * least-privilege page editor would otherwise lose the canvas for every page,
 * block-only pages included. That state, and a read that failed to refresh
 * what it had, are said beside the canvas instead — see
 * {@link ComponentsUnavailableNote}.
 *
 * Only the canvas waits: the shell, the rail and the inspector are about the
 * DOCUMENT, which is already in hand.
 */
function CanvasGate({
  styleError,
}: {
  styleError: Error | null;
}): React.JSX.Element {
  if (styleError !== null) {
    return (
      <p className="nx-inspector__note" data-canvas-state="failed">
        This site’s styles could not be loaded, so the canvas would not match
        the published page. Reload to try again.
      </p>
    );
  }
  return <CanvasLoading />;
}

/**
 * That the component definitions could not be read, said ABOVE a canvas that
 * still draws.
 *
 * The canvas is drawn without them — every instance on the page as the
 * could-not-be-loaded marker — because refusing to draw at all would take the
 * editor away from an author whose role simply cannot read components. What
 * this adds is the sentence that tells the marker apart from a deleted
 * component, and the one remedy reachable from here.
 */
function ComponentsUnavailableNote({
  state,
  retry,
}: {
  state: LibraryReadState;
  retry: () => void;
}): React.JSX.Element | null {
  const sentence = COMPONENT_READ_NOTES[state];
  if (sentence === undefined) return null;
  return (
    <p
      className="nx-inspector__note"
      role="status"
      data-canvas-state={`components-${state}`}
    >
      {sentence}{" "}
      <Button type="button" variant="ghost" size="sm" onClick={retry}>
        Try again
      </Button>
    </p>
  );
}

/**
 * What is said beside the canvas of a component read that failed, by how it
 * failed. Nothing for a read in flight or one that answered: the canvas
 * waits on the first and draws from the second.
 *
 * The two sentences differ in what is true of the instances on the page. A
 * read that never answered leaves them drawn as missing. One that answered
 * once and could not answer again leaves them drawn from that answer, which
 * an edit elsewhere may since have overtaken — so not missing, but possibly
 * out of date.
 */
const COMPONENT_READ_NOTES: Readonly<
  Partial<Record<LibraryReadState, string>>
> = {
  unavailable:
    "This site’s components could not be loaded, so any placed on this page draw as missing.",
  stale:
    "This site’s components could not be reloaded, so any placed on this page may draw out of date.",
};

/** The canvas, or what stands in its place while a read it needs is out. */
/** The region edited in place, or nothing while the page is edited. */
function editedArea(view: EditorView): RegionArea | undefined {
  const { target } = view.editing;
  return target.kind === "region" ? target.area : undefined;
}

/** The canvas's way into editing a region in place, and the region edited. */
function regionEditingProps(view: EditorView): {
  onEditRegion?: (area: RegionArea) => void;
  editingRegion?: CanvasEditingRegion;
} {
  const { requestEdit } = view.regionEditing;
  const editingRegion = canvasEditingOf(view.editing);
  return {
    ...(requestEdit === undefined ? {} : { onEditRegion: requestEdit }),
    ...(editingRegion === undefined ? {} : { editingRegion }),
  };
}

/**
 * The frame the page is drawn in, as both canvases draw it: at the device's
 * width, zoomed, in the language and the site mode being looked at, inside
 * the site's own layout where it serves one.
 */
function canvasFrameProps(
  view: EditorView
): Omit<React.ComponentProps<typeof CanvasFrame>, "overlay" | "children"> {
  const { canvasRender } = view;
  // The theme the frame draws the page in, and the tags over it.
  const previewed = previewedCanvas(view.previewMode, view.preview.previewing);
  return {
    width: view.frameWidth,
    // Any width from a small phone to Desktop, by the handles at the
    // frame's edges, kept apart from the device every edit goes to.
    previewWidth: {
      breakpoints: canvasRender.styleContext.breakpoints,
      edited: view.editedBreakpoint,
      deviceWidth: view.deviceWidth,
      override: view.previewWidth,
      onChange: view.setPreviewWidth,
    },
    zoom: view.zoom,
    onScale: view.setAppliedScale,
    title: view.pageTitle,
    // The language being edited, for a screen reader in the frame, and the
    // way it is written.
    lang: view.locale,
    dir: view.canvasDir,
    // The site's canvas route, where the site serves one, so the page is
    // drawn inside the site's own layout and stylesheets.
    source: view.canvasSource,
    onSourceFallback: view.onCanvasFallback,
    // While the site's page is on its way, the same loader the canvas shows
    // while its style loads, so the canvas is never blank while Layers
    // already lists the page's blocks.
    waiting: <CanvasLoading />,
    // Where the site's own layout draws around the page, for the notice
    // that visitors may see two headers.
    onSiteChrome: view.onSiteChrome,
    // The site mode the author picked, on the frame's document and the frame
    // element only; nothing picked draws the page's own.
    theme: previewed.theme,
    // One row: the variant previewed and the mode picked. Pinned to the
    // frame's viewport, so it stays in view while the page scrolls rather
    // than leaving with the page's top.
    pinned: previewed.tags,
  };
}

/**
 * What both canvases draw of the page: the document, the site's styles, the
 * selection and the way to change it, the regions of its layout, and the
 * conditions as the author is looking at them.
 */
function drawnCanvasProps(
  view: EditorView
): React.ComponentProps<typeof Canvas> {
  const { editor } = view;
  return {
    // The document as the open variant draws it, in a component's view, with
    // a selected block it hides on this device drawn while selected; the
    // document itself otherwise.
    document: view.reveal.document,
    rootRef: view.canvasRoot,
    onRoot: view.setCanvasElement,
    forcedState: view.shownStyleState,
    siteStyles: siteSheet(view.canvasSiteStyle),
    selectedId: editor.selectedId,
    selectedIds: editor.selection.ids,
    // A block selected on the canvas, or none on its ground, clears a
    // selected header or footer.
    onSelect: view.selectedRegion.selectOnCanvas,
    // The style context and the host policy, derived above so both are one
    // object with one identity rather than rebuilt per render.
    render: view.canvasRender,
    // The regions of the page's layout, drawn around it from the published
    // set, as a visitor gets them, and the one selected.
    regions: view.canvasRegions,
    selectedRegion: view.selectedRegion.selection.area,
    onSelectRegion: view.selectedRegion.selection.select,
    // The conditioned blocks visitors never see, because the page can't
    // check their conditions: badged in red on the canvas.
    conditionsUnchecked: view.conditionsUnchecked,
    // While the author applies the conditions for the previewed entry: a
    // hidden block drawn as its marker, a shown one badged.
    ...(view.conditionsApplied === undefined
      ? {}
      : { conditionsApplied: view.conditionsApplied }),
    // The page as drawn, the previewed entry's blocks composed in once,
    // here, with the conditions judged on it.
    composed: view.composedDocument,
    // On a set's own screen, where any page goes, between its header and
    // footer.
    ...placeholderOf(view),
  };
}

/**
 * The marks over the selection: a selected block the page hides on this
 * device is drawn anyway, and its ring says so; a selected placement's frame
 * is tagged with the name its Layers row reads.
 */
function canvasMarks(view: EditorView): React.JSX.Element {
  const { editor, canvasRender, componentLibrary } = view;
  return (
    <CanvasMarks
      revealed={view.reveal.ids}
      device={{
        breakpoints: canvasRender.styleContext.breakpoints,
        id: view.editedBreakpoint,
      }}
      nameOf={address =>
        blockNameOf(editor.document, address, componentLibrary.titleOf)
      }
      shownLabel={view.conditionsShownLabel}
    />
  );
}

/** Whether the canvas waits: on the site's style, or the first component read. */
function canvasWaits(view: EditorView): boolean {
  return (
    view.siteStylePending ||
    view.siteStyleError !== null ||
    view.componentLibrary.state === "pending"
  );
}

/** Whether the page drawn places a component, or may: read to its end. */
function placesComponents(view: EditorView): boolean {
  const usage = componentUsageIn(view.reveal.document.nodes);
  return usage.ids.length > 0 || !usage.complete;
}

/**
 * The canvas of a page that may only be looked at: drawn in its frame at
 * each screen size, with a click selecting a block and its marks, and no
 * control that edits (no toolbar, menu, drag, typing, "+", empty-page start
 * or header edited in place), nor the repair offer, which is an edit. The
 * notes that say the canvas may differ from the published page stay.
 */
function viewOnlyCanvasRegion(view: EditorView): React.JSX.Element {
  const { componentLibrary, visitorUnreadable, readMedia, editor } = view;
  return (
    <>
      {/* Only where the page places a component: someone who may only look
          at a page is often not let read the site's components, and on a
          page with none the note would warn of nothing. */}
      {placesComponents(view) ? (
        <ComponentsUnavailableNote
          state={componentLibrary.state}
          retry={componentLibrary.retry}
        />
      ) : null}
      <SiteLayoutNote
        fallback={view.canvasFallback}
        onRetry={view.retryCanvas}
      />
      {canvasWaits(view) ? (
        <CanvasGate styleError={view.siteStyleError} />
      ) : (
        <CanvasFrame
          {...canvasFrameProps(view)}
          overlay={
            <>
              {canvasMarks(view)}
              {/* Why a visitor won't see a bound value, as for an editor:
                  it is about the page, not an edit of it. */}
              <VisitorUnreadableBadges
                marked={visitorUnreadable}
                readMedia={readMedia}
                onSelect={editor.select}
                hidden={false}
              />
            </>
          }
        >
          {/* Inside the shared frame the site draws the entry in, as the
              editing canvas draws it. */}
          <EntryFramed kind={view.initialDocument.kind}>
            <Canvas {...drawnCanvasProps(view)} />
          </EntryFramed>
        </CanvasFrame>
      )}
    </>
  );
}

export function editorCanvasRegion(view: EditorView): React.JSX.Element {
  // A page that may only be looked at draws its own canvas, with no control
  // that edits it.
  if (view.readOnly !== undefined) return viewOnlyCanvasRegion(view);
  const {
    componentLibrary,
    siteStyleError,
    editor,
    canvasSiteStyle,
    canvasRender,
    drag,
    dragging,
    spacingScrub,
    slots,
    blocks,
    insertPicker,
    locale,
    canvasFallback,
    retryCanvas,
    siteChrome,
    siteHeaderFooter,
    visitorUnreadable,
    readMedia,
  } = view;
  return (
    <>
      {/*
            Held back until the stored style has arrived.

            `useSiteStyle` answers with the host's defaults while the read is in
            flight, and those defaults are a legitimate design rather than a
            placeholder — so a canvas mounted on them looks finished and is
            wrong at exactly the properties an admin overrode. The author would
            see the page re-lay-out under them, and could start dragging against
            a design the site does not have.

            A FAILED read is held back for the same reason, and it is not the
            same state. When the request exhausts its retry — a network fault,
            or a 403 for an editor without `read-site-style` — `pending` goes
            false while the merged value falls back to the config defaults. So
            "not pending" alone would mount a finished-looking canvas over a
            stored tier nobody has read, which is the exact problem the wait was
            added to prevent, arrived at down the failure path instead. Absent
            is not the same as unknown, and the author is told which.

            Only the canvas waits. The shell, the rail and the inspector are all
            about the DOCUMENT, which is already in hand, and blanking them
            would make the editor feel slower than it is. After the first open
            the read is cached, so this is one brief state per session rather
            than one per opening.
          */}
      <ComponentsUnavailableNote
        state={componentLibrary.state}
        retry={componentLibrary.retry}
      />
      {/*
        Beside the other notes about the page as a whole: a locked area that
        holds what its lock doesn't allow, and the repair the author can review
        and confirm.
      */}
      <RepairNotice editor={editor} />
      {/*
        Whether the page is drawn inside the site's own layout, and why not
        when it is not: without the site's stylesheets the canvas can differ
        from the published page.
      */}
      <SiteLayoutNote fallback={canvasFallback} onRetry={retryCanvas} />
      {/*
        Visitors may see two headers: the site's own layout draws around the
        page and a header & footer set draws inside it. Said once a session.
      */}
      <DoubleHeaderNotice
        siteChrome={siteChrome}
        setDrawn={(view.canvasRegions ?? []).length > 0}
        siteHeaderFooter={siteHeaderFooter}
      />
      {canvasWaits(view) ? (
        <CanvasGate styleError={siteStyleError} />
      ) : (
        /*
              Wrapped rather than passed in, because the menu opens over the
              WHOLE canvas and reads which block from the selection the canvas
              has already moved. The wrapper generates no box, so the canvas
              lays out exactly as it did.
            */
        <BlockContextMenu editor={editor}>
          {/*
            The page is drawn in a frame of its own at the device's width and
            height, so its media queries, `vw` and `vh` answer for the device
            and nothing of the admin's theme reaches it. The editor's chrome
            is the frame's overlay, drawn in this document over the frame.
          */}
          <CanvasFrame
            {...canvasFrameProps(view)}
            overlay={
              <>
                {/* While a header or footer is edited in place, the dim over
                    the rest of the canvas: a press on it changes nothing and
                    highlights Done. First, so the header's marks are drawn
                    over it. */}
                <RegionEditingScrim
                  area={editedArea(view)}
                  onPress={view.editing.pulseDone}
                />
                {/* "Use a component", opened from an empty area's band,
                    anchored where the band's button is. */}
                <EmptyRegionBandsOverlay
                  bands={view.emptyRegionBands}
                  cards={view.regionCards}
                  requestEdit={view.regionEditing.requestEdit}
                />
                {/* An Image with no picture: "Add an image" with Upload,
                    Media library and Link, and a file dropped on it, through
                    the admin's media library. First, so the marks, the drop
                    line and the toolbar are drawn over it. */}
                <CanvasImageStates
                  editor={editor}
                  {...(canvasRender.hostPolicy?.remotePatterns === undefined
                    ? {}
                    : {
                        remotePatterns: canvasRender.hostPolicy.remotePatterns,
                      })}
                  dragging={dragging}
                />
                {/* A picked form that is a draft, closed or deleted, and a
                    simple form with nowhere to send answers. */}
                <CanvasFormStates
                  editor={editor}
                  locale={locale}
                  hidden={dragging}
                />
                {/* An Embed with no link: "Paste a YouTube, Vimeo or other
                    link", stored with the provider's shape. */}
                <EmbedStates editor={editor} dragging={dragging} />
                {/* A selected block the page hides on this device is drawn
                    anyway, and its ring says so. */}
                {canvasMarks(view)}
                {/* Where the Add panel's highlighted tile would land: a line
                    with the panel's words, or an empty container lit. Not
                    while a block is dragged, whose own drop line says where
                    it lands. */}
                {dragging ? null : <InsertionLine document={editor.document} />}
                {/* A block whose bound value a visitor will not see says
                    so above its corner; pressing the badge selects it, and
                    the inspector says it in full. Hidden mid-drag, as the
                    other controls over the canvas are. */}
                <VisitorUnreadableBadges
                  marked={visitorUnreadable}
                  // A fallback chosen from the library is named in the
                  // tooltip by its file, read as the inspector reads it.
                  readMedia={readMedia}
                  onSelect={editor.select}
                  hidden={dragging}
                />
                {/* The line, and the row a drag from Add carries at the
                    pointer beside it. */}
                <DropIndicator target={drag.target} preview={drag.preview} />
                <DropRefusal drag={drag} document={editor.document} />
                {/*
                  Suppressed for the duration of a drag. The bar would otherwise
                  sit over the canvas the author is aiming at, naming a block
                  that is in the middle of moving.
                */}
                <CanvasBlockToolbar editor={editor} hidden={dragging} />
                {/*
                  Suppressed for the same reason and by the same signal. The
                  bands report a layout that is mid-change during a drag, so
                  every value on them is about to be wrong.
                */}
                <SpacingOverlay
                  editor={editor}
                  hidden={dragging}
                  /*
                   * The tier a spacing handle writes to, and what the canvas
                   * compiled this page under, read from the ONE context that
                   * compiled the sheet rather than derived a second time.
                   */
                  scrub={spacingScrub}
                />
                {/*
                  Suppressed during a drag for the same reason the toolbar and
                  the bands are. Shown otherwise: empty containers always draw
                  their placeholder outline, so the "+" over it always has one.
                  Pressed, it opens the in-place picker beside it, aimed INSIDE
                  the container for every block, with nothing selected on the
                  way.
                */}
                <EmptyContainerAppenders
                  document={editor.document}
                  slots={slots}
                  blocks={blocks}
                  hidden={dragging}
                  onAppend={(nodeId, control) =>
                    insertPicker.open(
                      { kind: "place", place: { inside: nodeId } },
                      elementAnchor(control)
                    )
                  }
                />
                {/*
                  The empty page's start area and the "+" in each gap. A gap's
                  "+" opens the in-place picker beside it, aimed at exactly
                  that gap, after the block before it, with nothing selected
                  on the way; mid-drag no "+" shows, as the drag's own line
                  says where a block lands. The start area's "＋ Add a block"
                  opens the picker at the page's top level, "Add a section"
                  opens Add on its Sections tab, with its search ready, and on
                  a page "Start typing" adds the title and a text block with
                  the cursor in it. An empty page's row of starter pages fills
                  the page from the one picked, as one undo step.
                */}
                {/* The empty page's start area and the "+" in each gap; on
                    a set's screen, none, its placeholder standing there. */}
                {pageInserters(view)}
                {/* A block just added that asks for a choice (Columns: its
                    layout) draws its chooser in place of its body until the
                    author picks or skips. Last, so it covers the "+" of the
                    block's own empty columns; hidden mid-drag. A store
                    of the page ends it. */}
                <CanvasFirstAddChoosers
                  editor={editor}
                  hidden={dragging}
                  // A Collection list's first step lists what this author
                  // may show, read as they would read it.
                  services={{
                    listLoopCollections: loopCollectionsIn(
                      view.locale,
                      view.userId
                    ),
                    listCustomSources: canvasNamedQueriesIn(
                      view.locale,
                      view.userId
                    ).sources,
                    // A Menu's first step lists the pages this author may
                    // link to, as the Pages panel lists them.
                    findSitePages: findSitePagesIn(view.locale),
                  }}
                />
                {/* "+ Add a question" under a selected Accordion: it adds the
                    next question, opens it and puts the cursor in its title.
                    Hidden mid-drag, as the other controls are. */}
                <AccordionAddQuestion
                  editor={editor}
                  hidden={dragging}
                  onEditText={view.preview.onEditText}
                />
                <LightTextHint
                  editor={editor}
                  hidden={dragging}
                  site={siteSheet(canvasSiteStyle)}
                />
                {/* On a collection template, the first plain text typed
                    into a block gets a one-time hint that it shows on every
                    entry. Not while a header or footer is edited in place:
                    that text is the site's, not the template's. */}
                <TemplateTextHint
                  editor={editor}
                  editing={typedValueOf(view.inline, view.editing.target.kind)}
                  hidden={dragging || view.editing.target.kind !== "page"}
                  // The right panel's own services, so the hint's picker
                  // lists the fields its bind button does.
                  services={viewServices(view, canvasRender.context?.locale)}
                />
              </>
            }
          >
            {/* The shared frame the site draws this entry inside, drawn
                greyed above and below its design, out of reach. */}
            <EntryFramed kind={view.initialDocument.kind}>
              <Canvas
                {...drawnCanvasProps(view)}
                // A list note's "Choose a field": the list selected and the
                // author taken to its first sort row.
                onListSortField={editor.askSortField}
                // An Entry content note's "Replace with Rich text connected
                // to …": a Rich text block connected to the field the note
                // names, in its place.
                onUseRichText={(id, field) =>
                  replaceWithRichTextBody(editor, id, field)
                }
                dragHandlers={drag.handlers}
                // Where the site default shows no header or footer: the band
                // saying so, with its ways to fill it.
                emptyRegions={view.emptyRegionBands.bands}
                // A double-click on a region, or Enter on it while selected,
                // edits it in place, for someone who may edit components; and
                // the region being edited, drawn from its live document with
                // its blocks addressed, the page around it inert under the dim.
                {...regionEditingProps(view)}
                // The same object those handlers came from, forwarded whole.
                // The canvas draws what the pointer currently means — which
                // block is in flight, which container is receiving it — and
                // decides none of it.
                drag={drag}
                // The pointer route into typing a block's text. Its keyboard
                // counterpart is the Enter binding, registered in the same
                // place so a surface cannot gain one without the other.
                onDoubleClick={view.preview.onDoubleClick}
              />
            </EntryFramed>
          </CanvasFrame>
        </BlockContextMenu>
      )}
    </>
  );
}

/**
 * The empty page's start area and the "+" in each gap, which open the
 * in-place picker at their place; none on a set's placeholder, which has no
 * page to add to.
 */
function pageInserters(view: EditorView): React.JSX.Element | null {
  if (editsPlaceholder(view)) return null;
  const { editor, insertPicker, componentLibrary, dragging, pageTitle } = view;
  return (
    <EditorPageInserters
      view={view}
      document={editor.document}
      selectedId={editor.selectedId}
      componentTitle={componentLibrary.titleOf}
      dragging={dragging}
      start={{
        ...(pageTitle === undefined ? {} : { title: pageTitle }),
        onStart: control =>
          insertPicker.open(
            {
              kind: "place",
              place: {
                at: { index: editor.document.nodes.length },
              },
            },
            elementAnchor(control)
          ),
        onSavedSection: () => view.openInsertPanel(undefined, "sections"),
        // "Start typing": the title and a text block added through the
        // editor, and the text block opened for typing as Enter opens it.
        typing: { editor, onEditText: view.preview.onEditText },
      }}
      onAddAfter={(nodeId, control) =>
        insertPicker.open(
          { kind: "place", place: { after: nodeId } },
          elementAnchor(control)
        )
      }
    />
  );
}

/** The placeholder a set's screen draws where any page goes, or nothing. */
function placeholderOf(view: EditorView): { placeholder?: string } {
  return view.set === undefined ? {} : { placeholder: PAGE_PLACEHOLDER_WORDS };
}

/**
 * Whether the editor is on a set's placeholder: a set's screen with neither
 * its header nor its footer edited in place. While one is, the document
 * edited is that component, which takes the canvas's add controls as it does
 * edited in place from a page.
 */
export function editsPlaceholder(
  view: Pick<EditorView, "set" | "editing">
): boolean {
  return view.set !== undefined && view.editing.target.kind === "page";
}
