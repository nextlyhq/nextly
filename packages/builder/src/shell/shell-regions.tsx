"use client";

/**
 * The shell's regions laid out: the top bar, the rail, the switched panel,
 * the canvas and the inspector, with their resizable widths.
 *
 * @module shell-regions
 */
import {
  EDITING_SHORTCUT_SCOPE,
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@nextlyhq/ui";
import { cn } from "@nextlyhq/ui/utils";
import * as React from "react";

import type { CanvasZoom } from "../canvas/canvas-zoom";
import { useZoomShortcuts } from "../canvas/canvas-zoom-control";
import { EDITOR_WORDS } from "../glossary/editor-words";
import { PANEL_TOGGLE_WORDS } from "../glossary/words";
import {
  BUILDER_CHROME_CLASS,
  MIN_CANVAS_PANEL_WIDTH,
  PANEL_BOUNDS,
  topologyKey,
  type ShellPreferences,
} from "../shell-state";

import { panelLabel } from "./editor-rail";
import { CanvasPanelBody } from "./shell-canvas-region";
import type { BuilderShellProps, PanelView } from "./shell-props";
import {
  panelAvailability,
  panelTopology,
  RailAndDialogs,
} from "./shell-rail-dialogs";
import {
  useRegionCycling,
  useSeparatorRegionEscape,
  type Region,
} from "./shell-region-cycling";
import { useSidePanels } from "./shell-side-panels";
import {
  PANEL_DIVIDER_CLASS,
  SIDE_PANEL_CLASS,
  useDesignSystemStylesheet,
} from "./shell-stylesheet";
import { CanvasToolsHiddenContext, ShellTopBar } from "./shell-top-bar";
import { ShowInspectorContext } from "./show-inspector";

export function ShellRegions({
  appliedScale = 1,
  onZoomPick,
  renderPanel,
  renderSettings,
  availablePanels,
  children,
  inspector,
  breadcrumb,
  details,
  checklist,
  canvasStrip,
  readOnly = false,
  preferences,
  update,
  active,
  loadCount,
  // The host's own parts of the top bar, handed to it whole.
  ...host
}: Omit<BuilderShellProps, "store"> & {
  /** The zoom picker, or absent where the host wired none. */
  onZoomPick: ((next: CanvasZoom) => void) | undefined;
  preferences: ShellPreferences;
  update: (change: (current: ShellPreferences) => ShellPreferences) => void;
  /**
   * Whether this subtree is the one the author is using.
   *
   * False while it sits mounted-but-hidden behind the narrow-viewport notice,
   * which is a state it cannot detect for itself: from in here a hidden shell
   * and a visible one render identically.
   */
  active: boolean;
  /**
   * How many times preferences have been loaded from a store.
   *
   * Restoring a layout happens once per load, and this is what "once" is
   * counted against: the group is remounted per load so the library
   * re-reads the restored layout at panel registration.
   *
   * ANY load, deliberately — unlike the write guard on the token effect, which
   * has to know WHOSE record arrived. A remount is a response to a new layout
   * being on screen, and the panels have to re-register against it whichever
   * store produced it: the swap that makes a count useless for deciding a write
   * is exactly a case that must remount. So the count and the identity are two
   * separate answers rather than one this could share.
   */
  loadCount: number;
}): React.JSX.Element {
  const regionRefs = React.useRef<Record<Region, HTMLElement | null>>({
    header: null,
    rail: null,
    panel: null,
    canvas: null,
    inspector: null,
  });
  // Declared before the hook that reads it: `chromeRef` is the shell's own root
  // element, which is what decides whether the author is inside this editor at
  // all — the chrome header sits outside every region but inside this.
  const chromeRef = React.useRef<HTMLDivElement | null>(null);
  // While the second view shows, the canvas's keys are off with its tools:
  // region cycling, the zoom and the side panels' keys.
  const { detailsShown, canvasActive } = secondViewState(details, active);
  const claimsKeys = useRegionCycling(regionRefs, chromeRef, canvasActive);
  useZoomShortcuts(onZoomPick, canvasActive, claimsKeys);
  const onKeyDownCapture = useSeparatorRegionEscape(regionRefs, canvasActive);
  useDesignSystemStylesheet(chromeRef);

  // Whether the host can fill a panel: see `panelAvailability`. One function
  // while the host's panels are the same, since the memoised rail reads it
  // as it draws and a new one each render would draw it again.
  // Nothing for a document the person may only read: its panels edit it.
  const isAvailable = React.useMemo(
    () => panelAvailability(availablePanels, readOnly),
    [availablePanels, readOnly]
  );

  /**
   * The open panel, NORMALISED against what the host can fill.
   *
   * Preferences outlive the code that wrote them, and availability can change
   * between mounts — a store restoring `layers` while the host now offers only
   * `add` would reserve a left panel whose content renders nothing. Leaving the
   * item off the rail does not help: nobody clicked it, the selection was
   * restored.
   *
   * Treated as closed instead, which is the same answer the shell gives for a
   * panel name it no longer recognises.
   */
  const {
    openPanel,
    inspectorShown,
    leftShown,
    selectPanel,
    toggleLeft,
    toggleInspector,
  } = useSidePanels(
    preferences,
    update,
    isAvailable,
    canvasActive,
    claimsKeys,
    regionRefs,
    readOnly
  );
  const mountedTopology = panelTopology(openPanel, inspectorShown);
  // For a control in the top bar, or above the canvas, that opens a setting:
  // the setting opens in the inspector, so a hidden one is shown.
  const showInspector = React.useCallback(
    () =>
      update(current =>
        current.inspectorHidden
          ? { ...current, inspectorHidden: false }
          : current
      ),
    [update]
  );

  const panelView: PanelView = {
    current: preferences.leftPanelView,
    choose: view => update(current => ({ ...current, leftPanelView: view })),
  };

  return (
    <div
      ref={chromeRef}
      onKeyDownCapture={onKeyDownCapture}
      // Never the caller's `className`, which the shell's measured wrapper
      // carries (the shell hands it none here).
      className={cn(
        BUILDER_CHROME_CLASS,
        // Clipped rather than hidden: a hidden overflow can still be scrolled
        // by focus or `scrollIntoView`, which moved the whole editor up.
        "relative flex h-full w-full flex-col overflow-clip"
      )}
    >
      <ShowInspectorContext.Provider value={showInspector}>
        <CanvasToolsHiddenContext.Provider value={detailsShown}>
          <ShellTopBar
            headerRef={element => {
              regionRefs.current.header = element;
            }}
            {...hostTopBar(host)}
            zoom={preferences.zoom}
            appliedScale={appliedScale}
            onZoomPick={onZoomPick}
            leftShown={leftShown}
            inspectorShown={inspectorShown}
            onLeft={toggleLeft}
            onInspector={toggleInspector}
          />
        </CanvasToolsHiddenContext.Provider>
      </ShowInspectorContext.Provider>

      <div {...canvasSideProps(detailsShown)}>
        <RailAndDialogs
          // None for a document the person may only read.
          hidden={readOnly}
          active={active}
          renderSettings={renderSettings}
          railRef={element => {
            regionRefs.current.rail = element;
          }}
          openPanel={openPanel}
          isAvailable={isAvailable}
          onSelect={selectPanel}
          // The panel keys answer only for the shell that is showing and that
          // the author is in, the check F6 and mod+\ already make, and only
          // while the author has not turned them off in Help.
          claimsKeys={() => active && claimsKeys()}
          panelKeys={{
            // On unless turned off, as a preference written before there
            // was a switch reads.
            on: preferences.panelKeys !== false,
            onChange: on => update(current => ({ ...current, panelKeys: on })),
          }}
        />

        <ResizablePanelGroup
          // Remounted when a store is LOADED, which is the only way the library
          // applies a layout: it reads `defaultLayout` when the panels REGISTER
          // and a later prop change merely assigns it. Restoration therefore
          // happens where the library already does it, rather than being
          // reapplied afterwards through the imperative API — which is what made
          // the units, the key order and the mount timing this component's
          // problems to solve.
          key={loadCount}
          orientation="horizontal"
          // Selected by the panel set actually mounted, so an arrangement with
          // no stored layout falls through to the panels' declared widths
          // instead of inheriting another arrangement's.
          defaultLayout={preferences.layouts[mountedTopology]}
          onLayoutChanged={(layout, meta) => {
            // The group reports every layout it settles on, not only the ones a
            // person asked for. Mounting, recomputing constraints and reacting
            // to a changed default all arrive here too, and the mount pass
            // arrives BEFORE the restored layout has taken effect — so writing
            // unconditionally saves the freshly measured default over the
            // layout being restored, and the panel widths reset on every
            // reload while appearing to persist within a session.
            //
            // `isUserInteraction` is the library's own account of which of
            // those it was: true only for a pointer drag or a resize key on a
            // separator. Dragging a separator is the one event that states an
            // intent about widths, and it is the only one worth remembering.
            if (!meta.isUserInteraction) return;
            // Stored under the topology it was measured for, and keyed from the
            // layout's OWN ids rather than from a separate description of the
            // panel set. `defaultLayout` consumes the same flex-grow weights
            // this reports, so the value makes a round trip in one unit and
            // never meets the percentage side of the API.
            update(current => ({
              ...current,
              layouts: {
                ...current.layouts,
                [topologyKey(Object.keys(layout))]: { ...layout },
              },
            }));
          }}
          className="min-w-0 flex-1"
        >
          {openPanel !== null ? (
            <>
              <ResizablePanel
                id="panel"
                minSize={PANEL_BOUNDS.left.min}
                maxSize={PANEL_BOUNDS.left.max}
                defaultSize={PANEL_BOUNDS.left.initial}
              >
                <section
                  ref={element => {
                    regionRefs.current.panel = element;
                  }}
                  tabIndex={-1}
                  aria-label={panelLabel(openPanel)}
                  className={SIDE_PANEL_CLASS}
                  // An editing surface: a word typed here with no field
                  // focused runs no shortcut that opens on a plain character,
                  // neither the editor's panel keys nor the admin's go-to
                  // keys (`g r`).
                  {...EDITING_SHORTCUT_SCOPE}
                >
                  {/* Keyed by the panel, because the prop's contract says the
                      result is keyed by the panel and React's default
                      reconciliation does not honour that. A caller rendering one
                      component for several panels — `<MyPanel kind={panel} />`,
                      which is what this package's own README suggests — puts the
                      same element type at the same position, so switching from
                      Layers to Tokens UPDATES that instance rather than mounting
                      a new one: its state, its effects and any uncontrolled
                      input values follow the author into a different tool. */}
                  <React.Fragment key={openPanel}>
                    {renderPanel?.(openPanel, panelView)}
                  </React.Fragment>
                </section>
              </ResizablePanel>
              {/* Named for what it DIVIDES rather than for itself. A keyboard
                  user lands here between two regions and hears its position;
                  "Panel and canvas" is what makes the position mean something.
                  The panel side is named by its role rather than by which
                  panel is open, because the name would otherwise change under
                  a user who is standing on it. */}
              <ResizableHandle
                withGrip
                aria-label="Panel and canvas"
                className={PANEL_DIVIDER_CLASS}
              />
            </>
          ) : null}

          <ResizablePanel id="canvas" minSize={MIN_CANVAS_PANEL_WIDTH}>
            {/* The strip above the canvas sends the author there too. */}
            <ShowInspectorContext.Provider value={showInspector}>
              <CanvasPanelBody
                canvasStrip={canvasStrip}
                checklist={checklist}
                regionRef={element => {
                  regionRefs.current.canvas = element;
                }}
              >
                {children}
              </CanvasPanelBody>
            </ShowInspectorContext.Provider>
          </ResizablePanel>

          {inspectorShown ? (
            <>
              <ResizableHandle
                withGrip
                aria-label={`Canvas and ${PANEL_TOGGLE_WORDS.rightPanel.toLowerCase()}`}
                className={PANEL_DIVIDER_CLASS}
              />

              <ResizablePanel
                id="inspector"
                minSize={PANEL_BOUNDS.inspector.min}
                maxSize={PANEL_BOUNDS.inspector.max}
                defaultSize={PANEL_BOUNDS.inspector.initial}
              >
                <aside
                  ref={element => {
                    regionRefs.current.inspector = element;
                  }}
                  tabIndex={-1}
                  aria-label={PANEL_TOGGLE_WORDS.rightPanel}
                  className={SIDE_PANEL_CLASS}
                  // An editing surface, as the left panel is.
                  {...EDITING_SHORTCUT_SCOPE}
                >
                  {inspector}
                </aside>
              </ResizablePanel>
            </>
          ) : null}
        </ResizablePanelGroup>
      </div>
      <SecondView details={details} canvas={() => regionRefs.current.canvas} />

      {/*
        No `aria-label`. A `<footer>` nested inside a section is `generic`, and
        `aria-label` is PROHIBITED on that role — so the name was not announced
        and the element was invalid. Nothing is lost: the breadcrumb inside
        names itself ("Current location"), which is the thing a
        reader actually lands on.
      */}
      <ShellFooter hidden={detailsShown}>{breadcrumb}</ShellFooter>
    </div>
  );
}

/** What the host puts in the top bar: the exit, the title and its three columns. */
type HostTopBar = Pick<
  BuilderShellProps,
  "onExit" | "exitLabel" | "title" | "topBar" | "topBarCenter" | "topBarEnd"
>;

/** The host's parts of the top bar, from the props the shell was handed. */
function hostTopBar(props: HostTopBar): HostTopBar {
  const { onExit, exitLabel, title, topBar, topBarCenter, topBarEnd } = props;
  return { onExit, exitLabel, title, topBar, topBarCenter, topBarEnd };
}

/**
 * The host's second view, over the canvas's row and the bottom bar (under
 * the top bar, whose height it starts below) while shown,
 * and invisible and inert otherwise: drawn from the first time it is shown, and kept after, so
 * it keeps its place, its scroll and what its fields hold across a switch.
 */
function SecondView({
  details,
  canvas,
}: Pick<BuilderShellProps, "details"> & {
  /** The canvas's region, where focus goes back to as the canvas shows. */
  canvas: () => HTMLElement | null;
}): React.JSX.Element | null {
  const shown = details?.shown === true;
  const [drawn, setDrawn] = React.useState(shown);
  if (shown && !drawn) setDrawn(true);
  const own = React.useRef<HTMLElement | null>(null);
  useFocusFollowsView(shown, own, canvas);
  if (details === undefined || !drawn) return null;
  return (
    <section
      ref={own}
      // Focusable by script, not by Tab, as the editor's other regions are:
      // focus lands here when what held it steps aside.
      tabIndex={-1}
      aria-label={EDITOR_WORDS.details}
      className={cn(
        "absolute inset-x-0 top-12 bottom-0 z-[1] overflow-auto focus:outline-none",
        !shown && "invisible"
      )}
      inert={!shown}
      data-builder-details=""
    >
      {details.content}
    </section>
  );
}

/**
 * Focus kept on screen across a switch. A switch made from the bar leaves
 * focus on the bar, which stays; one made from inside the side that steps
 * aside (a door in the right panel, Back from a field) would leave it on an
 * inert element or on nothing, so it moves to the side now shown.
 */
function useFocusFollowsView(
  shown: boolean,
  own: React.RefObject<HTMLElement | null>,
  canvas: () => HTMLElement | null
): void {
  const latestCanvas = React.useRef(canvas);
  latestCanvas.current = canvas;
  const first = React.useRef(true);
  React.useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    const active = document.activeElement;
    const lost =
      active === null ||
      active === document.body ||
      active.closest("[inert]") !== null;
    if (!lost) return;
    (shown ? own.current : latestCanvas.current())?.focus({
      preventScroll: true,
    });
  }, [shown, own]);
}

/** Whether the second view shows, and whether the canvas's keys are on. */
function secondViewState(
  details: BuilderShellProps["details"],
  active: boolean
): { detailsShown: boolean; canvasActive: boolean } {
  const detailsShown = details?.shown === true;
  return { detailsShown, canvasActive: active && !detailsShown };
}

/**
 * The row of the left bar, the panels, the canvas and the right panel,
 * stepped aside, never unmounted, while the second view shows: invisible and
 * inert, keeping its size, so the canvas keeps its zoom, scroll and selection
 * and the panels what they hold.
 */
function canvasSideProps(aside: boolean): {
  className: string;
  inert: boolean;
  "data-canvas-side": string;
} {
  return {
    className: cn("flex min-h-0 flex-1", aside && "invisible"),
    inert: aside,
    "data-canvas-side": "",
  };
}

/**
 * The bottom bar with the trail. No `aria-label`: a `<footer>` nested inside a
 * section is `generic`, and `aria-label` is prohibited on that role; the
 * breadcrumb inside names itself ("Current location"). The trail names blocks
 * on the canvas, so it steps aside with it.
 */
function ShellFooter({
  hidden,
  children,
}: {
  hidden: boolean;
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <footer
      // Invisible and inert rather than removed, keeping its height, so the
      // canvas's room, and so its scroll, is the same when it comes back.
      inert={hidden}
      aria-hidden={hidden || undefined}
      className={cn(
        "border-[color:var(--nx-builder-divider)] text-[color:var(--nx-builder-text-muted)] flex h-8 shrink-0 items-center gap-2 border-t px-3 text-xs",
        hidden && "invisible"
      )}
    >
      {children}
    </footer>
  );
}
