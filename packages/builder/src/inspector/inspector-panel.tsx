"use client";

/**
 * The inspector: editing the selected block's props.
 *
 * Draws what `inspector` decides and decides nothing itself — which props a
 * block exposes, in what order, and the patch that changes one all live there,
 * where they can be asserted without a DOM.
 *
 * **Text writes as it is typed**, so the canvas follows every keystroke. Undo
 * is built from op inverses, and an op per character would make one undo
 * remove one letter, so the writes of one stretch of typing share a run
 * (`live-draft.ts`, over `typing-run.ts`) that the history keeps as ONE step:
 * undo takes back the whole edit, which is what an author means by "undo that
 * change". Blur and Enter end the run. A value that is not one yet (`12p`,
 * half a hex colour) writes nothing, so the canvas keeps the last valid one.
 * A shared style is the exception: it is stored on the site at once, so its
 * fields write when the edit ends.
 *
 * Discrete controls — a checkbox, a select — commit immediately. There is no
 * typing to group, and waiting for blur on a checkbox would leave the canvas
 * disagreeing with a control the author has already changed.
 *
 * This module draws the panel, its three tabs and the surface a selection
 * gets, and is the entry for the rest: what the panel takes is in
 * `inspector-panel-types.ts`, the style state it edits and the tab it shows
 * in `inspector-style-state.ts`, the Content tab in `inspector-content-tab.tsx`
 * and its generated fields in `inspector-content-fields.tsx`, the Style tab
 * in `inspector-style-tab.tsx`, the Advanced tab in
 * `inspector-advanced-tab.tsx`, and the panel for several blocks in
 * `many-blocks-panel.tsx`.
 *
 * @module inspector-panel
 */

import {
  BASE_BREAKPOINT,
  findNode,
  type BlockDocument,
  type BlockNode,
  STYLE_STATES,
  type BreakpointId,
  type BreakpointSet,
  type ComponentLookup,
  type NamedClass,
  type StyleState,
} from "@nextlyhq/blocks-engine";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@nextlyhq/ui";
import * as React from "react";

import { CanvasPassageContext } from "../canvas/canvas-passage";
import { useCanvasReading } from "../canvas/use-canvas-reading";
import { EDIT_REACH_WORDS, EDITOR_WORDS } from "../glossary/editor-words";
import {
  blockLookGroups,
  isSharedLook,
  sameLook,
  type BlockLookRow,
} from "../panels/design/block-look-rows";
import { BlockPopupSteps } from "../popups/block-popover";
import type { EditorState } from "../store/editor-state";
import { FieldsOfDocument } from "../store/field-edit";
import { TypingCancel } from "../store/live-draft";
import type { PlainFlow } from "../styles/plain-layout";

import { useAskedSetting } from "./asked-setting";
import { BlockCard, type CardVerbs } from "./block-card";
import {
  ComponentFieldsContext,
  ComponentFieldsScope,
  ExposedFieldsList,
  type ComponentFieldsBinding,
} from "./component-fields-panel";
import {
  ComponentVariantsContext,
  ComponentVariantsSection,
} from "./component-variants-panel";
import {
  blockStyleIcon,
  BlockStyleIconContext,
} from "./content/block-style-icon";
import { ContentServicesContext } from "./content/content-controls";
import { galleryPictureOf } from "./content/gallery-pictures";
import { CssNamesProvider } from "./css-names-context";
import { CustomCssStyleLine } from "./custom-css-section";
import { HiddenStatus } from "./hide-on";
import {
  inspectorTabsOf,
  inspectSelection,
  lockOp,
  lockStateOf,
  layersLockChangeable,
  lockStatusOf,
  lockViewOf,
  renameOp,
  selectedNode,
  type BlockInspection,
  type InspectorTab,
} from "./inspector";
import { AdvancedTab } from "./inspector-advanced-tab";
import { commitProp, ContentTab } from "./inspector-content-tab";
import type {
  ComponentLibrary,
  DocumentSettingsView,
  InspectorPanelProps,
  StyleStateBinding,
} from "./inspector-panel-types";
import { openingTabFor, shownTab } from "./inspector-style-state";
import { StyleTab } from "./inspector-style-tab";
import { inspectInstance, type InstanceInspection } from "./instance-inspector";
import { InstanceInspectorPanel } from "./instance-inspector-panel";
import { LookInspector, sharedLookRow } from "./look-inspector";
import { ManyBlocksPanel } from "./many-blocks-panel";
import { PanelFoldsProvider } from "./panel-folds-context";
import { PanelOptionItems } from "./panel-options";
import {
  advancedEntries,
  arrangeEntries,
  contentEntries,
  styleEntries,
} from "./settings-entries";
import {
  ChangedElsewhere,
  FilterNote,
  SettingsFilterProvider,
  SettingsMatchProvider,
  SettingsSearchButton,
  SettingsSearchRow,
  settingsMatch,
  TabCount,
  StyleReportContext,
  useFilterState,
  useFindShortcut,
  type ReportedStyle,
  type SettingsMatch,
} from "./settings-filter";
import {
  changedElsewhere,
  filtering,
  type SettingEntry,
  type SettingsFilter,
  type StoredStyles,
} from "./settings-index";
import { arrangeCssProperties } from "./style-inspector/css-properties";
import { blockStyleEntries } from "./style-inspector/look-tiles-view";
import { stateLabel } from "./style-inspector/state-switcher";
import { inspectStyle } from "./style-inspector/style-inspector";
import { breakpointLabel } from "./style-inspector/style-provenance-indicators";
import { textStyleEntries } from "./style-inspector/text-style-picker";
import { placedDefinition } from "./variant-picker";

// What the panel takes, the style state it edits, the Content and Style tabs,
// the Content tab's fields and the panel for several blocks live in modules
// of their own beside it; every name this module exported still is.
// Part of this module's exported names; no importer in the package reads them.
// fallow-ignore-next-line unused-type
export type { ComponentLibrary } from "./inspector-panel-types";
// fallow-ignore-next-line unused-type
export type { StyleStateBinding } from "./inspector-panel-types";
export type {
  BlockInspectorResolver,
  InspectorPanelProps,
} from "./inspector-panel-types";
export { editedStyleState } from "./inspector-style-state";

/**
 * The inspector's tabs: what the block says, shows or links to; how it looks;
 * and how it is built into the page (where and when it shows, its HTML).
 *
 * Three, as Elementor, Divi and Breakdance split a block's settings, so the
 * settings that change the HTML but not what a visitor reads have a place of
 * their own rather than a fold at the end of Content. A block has only the
 * tabs that hold something for it (`inspectorTabsOf`).
 */
const INSPECTOR_TABS: readonly { value: InspectorTab; label: string }[] = [
  { value: "content", label: EDITOR_WORDS.content },
  { value: "style", label: EDITOR_WORDS.style },
  { value: "advanced", label: EDITOR_WORDS.advanced },
];

/** The inspector's tab names, in order, as an author reads them. */
export function inspectorTabLabels(): string[] {
  return INSPECTOR_TABS.map(tab => tab.label);
}

/**
 * What a host that supplies no library is judged under: nothing resolves, so an
 * instance reads as one whose definition could not be loaded. A shared instance
 * rather than a fresh one per render, because the inspection is recomputed
 * every render and a fresh empty map is a new identity for nothing.
 */
const NO_LIBRARY: ComponentLibrary = { definitions: new Map(), components: [] };

/** The selected instance, under the library the host supplied or the empty one. */
function selectedInstance(
  editor: EditorState,
  library: ComponentLibrary = NO_LIBRARY
): InstanceInspection | null {
  return inspectInstance(
    editor.document,
    editor.selectedId,
    library.definitions,
    library.components,
    lockViewOf(editor)
  );
}

/**
 * Which surface a selection gets: one drawn WITHOUT the tab strip, or the
 * block whose tabs apply.
 *
 * A discriminated answer rather than "an element or null", so the caller that
 * goes on to draw the tabs holds a BLOCK inspection by type rather than a
 * maybe it has to re-check.
 *
 * Three selections get a surface of their own, and the order is the rule.
 * Several blocks first: a selection of several instances is still several
 * blocks, and the lock is still the one thing well defined across them. An
 * instance next, before the empty case: the block inspection IS empty for an
 * instance — its type is not in the registry — and answering "select a block"
 * to an author who just clicked a component was the state that surface
 * replaces. Nothing selected last: the document's own settings, and no
 * tabs.
 */
function surfaceFor(
  editor: EditorState,
  instance: InstanceInspection | null,
  inspection: BlockInspection | null,
  verbs: CardVerbs | undefined,
  fields: ComponentFieldsBinding | undefined,
  definitions: ComponentLookup,
  /** The canvas's root, where the instance panel marks a placement's parts. */
  canvasRoot: HTMLElement | null | undefined,
  /** The host's view of the open document, drawn while nothing is selected. */
  documentSettings: DocumentSettingsView | undefined,
  /** The site's styles, for a component's Style choices. */
  classLibrary: readonly NamedClass[] | undefined
):
  | { readonly tabless: React.JSX.Element }
  | { readonly block: BlockInspection } {
  /*
   * Several blocks selected: a different panel, not a thinner one.
   *
   * Showing the primary's name and props while six blocks are selected would
   * describe one block and act on one block, on a screen where the canvas shows
   * six outlined and the toolbar's delete removes all of them. The two surfaces
   * would be answering different questions with the same words.
   *
   * Per-property batch editing — one field showing "Mixed" and writing to every
   * block — is Plan 05's batch edit and is deliberately not here. What IS here
   * is the one property that is well defined across any set today, because it
   * is a flag rather than a value: the lock.
   */
  if (editor.selection.ids.length > 1) {
    return {
      tabless: (
        <ManyBlocksPanel
          editor={editor}
          count={editor.selection.ids.length}
          lock={lockStateOf(editor.document, editor.selection.ids)}
        />
      ),
    };
  }
  if (instance !== null) {
    return {
      tabless: (
        <InstanceInspectorPanel
          inspection={instance}
          editor={editor}
          verbs={verbs}
          definition={placedDefinition(definitions, instance.componentId)}
          canvasRoot={canvasRoot}
          library={classLibrary}
        />
      ),
    };
  }
  /*
   * Nothing selected: the open document's own settings, drawn by the host
   * (a page's title, address and header & footer), in the same frame and so
   * at the same width, so the canvas never rescales on a click. Tabs are
   * withheld: a Style tab over no selection would offer an author somewhere
   * to click that can never show anything.
   *
   * In a component's own view, nothing selected means the component itself
   * is what is being looked at, so its exposed fields are listed, and the
   * variants that preset them under those, handed to the host to place
   * among its own rows.
   */
  if (editor.selectedId === null) {
    const own =
      inspection === null && fields !== undefined ? (
        <ExposedFieldsList binding={fields} editor={editor}>
          <ComponentVariantsSection
            editor={editor}
            component={fields.context.component}
            library={classLibrary}
          />
        </ExposedFieldsList>
      ) : null;
    return {
      tabless: (
        <div className="nx-inspector" data-empty="no-selection">
          {documentSettings === undefined ? own : documentSettings(own)}
        </div>
      ),
    };
  }
  // A block whose type this site does not register: nothing to edit it with.
  if (inspection === null) {
    return {
      tabless: (
        <div className="nx-inspector" data-empty="unregistered">
          <p className="nx-inspector__note">
            {"This block can't be edited here: its type isn't on this site."}
          </p>
        </div>
      ),
    };
  }
  return { block: inspection };
}

/**
 * The inspector, inside the component's own view when the document is a
 * component: the scope holds the removal dialog and hands every control the
 * binding, so the panel below draws the same whichever document it edits.
 */
export function InspectorPanel({
  componentFields,
  componentVariants,
  canvasPassage = null,
  regionCard,
  ...panel
}: InspectorPanelProps): React.JSX.Element {
  // A header or footer selected on the canvas: the host's card for it, in
  // the panel's frame, so the canvas keeps its width. Never beside a block's
  // settings, which a region's selection has already cleared.
  if (regionCard !== undefined && panel.editor.selectedId === null) {
    return (
      <div className="nx-inspector" data-empty="region">
        {regionCard}
      </div>
    );
  }
  const look = editedLook(panel);
  if (look !== undefined && panel.lookEditing !== undefined) {
    // The host's services reach a look's Style controls as they reach a
    // block's, so a look's background image is chosen from the Media library
    // too rather than only pasted as a link.
    return (
      <ContentServicesContext.Provider value={panel.contentServices}>
        <LookInspector
          editor={panel.editor}
          look={look}
          host={panel.sharedStyles}
          onExit={panel.lookEditing.onExit}
          library={panel.classLibrary ?? []}
          canvasRoot={panel.canvasRoot}
          sampleRender={panel.sampleRender}
          policy={panel.policy}
          breakpoint={panel.breakpoint}
          cascade={panel.cascade}
          breakpoints={panel.breakpoints}
          previewContainer={panel.previewContainer}
          liveBreakpoints={panel.liveBreakpoints}
          onJumpToBreakpoint={panel.onJumpToBreakpoint}
          tokens={panel.tokens}
          fonts={panel.fonts}
        />
      </ContentServicesContext.Provider>
    );
  }
  return (
    <ComponentFieldsScope editor={panel.editor} host={componentFields}>
      <ComponentVariantsContext.Provider value={componentVariants}>
        <CanvasPassageContext.Provider value={canvasPassage}>
          <PanelFoldsProvider>
            <CssNamesProvider>
              <SettingsFilterProvider>
                {/* Escape in a field being typed puts its writes back, and
                    a draft here is the page's until it is written. What a
                    popup that edits the block changes is one step. */}
                <TypingCancel.Provider value={panel.editor.cancelTyping}>
                  <FieldsOfDocument.Provider value={true}>
                    <BlockPopupSteps.Provider value={panel.editor.steps}>
                      <SelectionInspector {...panel} />
                    </BlockPopupSteps.Provider>
                  </FieldsOfDocument.Provider>
                </TypingCancel.Provider>
              </SettingsFilterProvider>
            </CssNamesProvider>
          </PanelFoldsProvider>
        </CanvasPassageContext.Provider>
      </ComponentVariantsContext.Provider>
    </ComponentFieldsScope>
  );
}

/**
 * The look the inspector edits on its own: the one the host names, while no
 * block is selected and the look is still one the site renders or reads.
 * Selecting a block edits the block, whatever look was chosen.
 */
function editedLook(
  panel: Pick<InspectorPanelProps, "editor" | "classLibrary" | "lookEditing">
): BlockLookRow | undefined {
  const key = panel.lookEditing?.look;
  if (key === undefined || panel.editor.selectedId !== null) return undefined;
  const library = panel.classLibrary ?? [];
  if (isSharedLook(key)) return sharedLookRow(library, key.id);
  return blockLookGroups(library, new Set())
    .flatMap(group => group.rows)
    .find(row => sameLook(row, key));
}

/**
 * The tab the panel shows, and the author's choice of one.
 *
 * OPENS ON STYLE when a host mounts with a state already chosen. A binding
 * naming a non-base state is a host restoring what an author was editing, and
 * this panel's contract is that such a state and `Canvas.forcedState` are the
 * same value — so opening on Content would leave the canvas drawing a block
 * mid-hover with the only control that explains or clears it behind a tab
 * nobody was told to open. The rule that drops the state on leaving Style
 * cannot catch that: it acts on a CHANGE of tab, and a mount is not one.
 * Honouring the state rather than clearing it, for the reason the multi-
 * selection case does the same: the host asked for it deliberately, and
 * resetting would silently discard what it restored.
 *
 * The tab on screen is the author's, or the selected block's first where it
 * lacks the author's (`shownTab`).
 *
 * Leaving Style drops the forced interaction state. The state control sits
 * inside the Style tab and goes off screen with it, so a state left on would
 * be a canvas drawing a button mid-press with no control on screen saying
 * why. However Style is left — a click on another tab, or a block that shows
 * its first tab because it lacks the author's — the canvas goes back to
 * Normal. On a CHANGE of the tab shown, compared with the last one, rather
 * than on every render: a mount, or a render that reasserts the same tab, is
 * no leaving, and a host that restored a state deliberately keeps it.
 *
 * Selecting ANOTHER block goes back to Normal too, on Style as well (R-60):
 * a state is edited on the block it was chosen on, and carrying Hover to the
 * next block would edit its hover look while the author meant its normal
 * one. Compared with the last block selected on its own, so a Shift-click
 * that ADDS a block to the selection is no change of block (the canvas only
 * shows Normal while several are selected), and clicking back to the one
 * block keeps its state.
 *
 * A block just added from Add opens on Content too, once per add, the way a
 * list's sort asked for from the canvas does: what a new block says is the
 * first thing an author sets, and the tab used on the last block (Advanced,
 * say) would greet it with settings that are not. A block with no Content
 * tab opens on its first. That tab then stays the chosen one, so the next
 * selection keeps it: the tab the author sees is the tab that is kept. Only
 * an add after the panel mounted counts; a panel mounting again under the
 * same count is no new add.
 *
 * @param styleState - the state the host restored, and its setter
 * @param asked - the count of the latest ask to fix a list's sort, which is
 *   on the Content tab
 * @param added - the count of blocks added from Add, the newest selected
 * @param inspection - the selected block, whose tabs decide the one shown
 * @param selection - what is selected, for the block selected on its own
 */
function useInspectorTab(
  styleState: StyleStateBinding | undefined,
  asked: number | undefined,
  added: number | undefined,
  inspection: BlockInspection | null,
  selection: EditorState["selection"]
): { readonly shown: string; readonly choose: (tab: string) => void } {
  // The tab the AUTHOR chose, kept whichever block is selected.
  const [tab, setTab] = React.useState<string>(() => openingTabFor(styleState));
  // A list's sort asked for from its canvas note is on the Content tab, so
  // the author is taken there, once per ask, from wherever they were.
  // Each ask moves the tab once: a new style-state setter is no new ask.
  useContentOnce(asked, () => {
    setTab("content");
  });
  // And a block just added from Add, once per add after the mount: Content,
  // or the new block's first tab where it has none, kept as the chosen tab.
  const tabsOfAdded =
    inspection === null ? undefined : inspectorTabsOf(inspection);
  useContentOnce(
    added,
    () => {
      setTab(
        tabsOfAdded === undefined ? "content" : shownTab("content", tabsOfAdded)
      );
    },
    { fromMount: true }
  );

  const shown =
    inspection === null ? tab : shownTab(tab, inspectorTabsOf(inspection));
  const onStyleStateChange = styleState?.onChange;
  const lastShown = React.useRef(shown);
  React.useEffect(() => {
    const left = lastShown.current === "style" && shown !== "style";
    lastShown.current = shown;
    if (left) onStyleStateChange?.("base");
  }, [shown, onStyleStateChange]);
  useNormalOnAnotherBlock(styleState, selection);
  return { shown, choose: setTab };
}

/**
 * Back to Normal when a different block becomes the one selected on its own
 * (see {@link useInspectorTab}). A selection of several, or of none, changes
 * nothing and is not remembered, so only the next single block is compared
 * with the last one; nothing is asked of the host while the state is Normal.
 */
function useNormalOnAnotherBlock(
  styleState: StyleStateBinding | undefined,
  selection: EditorState["selection"]
): void {
  const single = selection.ids.length === 1 ? selection.primary : null;
  const lastSingle = React.useRef(single);
  const editing = styleState?.state ?? "base";
  const onStyleStateChange = styleState?.onChange;
  React.useEffect(() => {
    if (single === null) return;
    const another = lastSingle.current !== null && lastSingle.current !== single;
    lastSingle.current = single;
    if (another && editing !== "base") onStyleStateChange?.("base");
  }, [single, editing, onStyleStateChange]);
}

/**
 * Keep the panel's top's height on the panel as `--nx-inspector-head-size`,
 * so the editing bar sticks right under it whatever the top holds (a lock
 * line, the search row while open). Measured, since what the top holds
 * changes with the block and the author's search; nothing where the browser
 * cannot observe a size.
 */
function useHeadSize(
  root: React.RefObject<HTMLDivElement | null>
): (top: HTMLDivElement | null) => void {
  const observer = React.useRef<ResizeObserver | null>(null);
  return React.useCallback(
    (top: HTMLDivElement | null) => {
      observer.current?.disconnect();
      observer.current = null;
      if (top === null || typeof ResizeObserver === "undefined") return;
      const watch = new ResizeObserver(() => {
        // Its layout height: the panel is never transformed, so this is
        // the room it takes at the top.
        root.current?.style.setProperty(
          "--nx-inspector-head-size",
          `${String(top.offsetHeight)}px`
        );
      });
      watch.observe(top);
      observer.current = watch;
    },
    [root]
  );
}

/**
 * Answer each new count once; a count already answered moves nothing, so a
 * re-render, or a new setter, is no new ask. Held per count rather than per
 * event, so each host only has to count. `fromMount` takes the count the
 * panel mounts with as answered, so only a later one moves the tab.
 *
 * The answer is read when the count changes, from the render that brought
 * it, so it sees the block selected with it.
 */
function useContentOnce(
  count: number | undefined,
  answer: () => void,
  { fromMount = false }: { readonly fromMount?: boolean } = {}
): void {
  const answered = React.useRef<number | undefined>(
    fromMount ? count : undefined
  );
  const latest = React.useRef(answer);
  latest.current = answer;
  React.useEffect(() => {
    if (count === undefined || count === answered.current) return;
    answered.current = count;
    latest.current();
  }, [count]);
}

/** The tab list: one Tab stop, with arrows, Home and End between the tabs. */
function InspectorTabList({
  tabs,
}: {
  tabs: readonly InspectorTab[];
}): React.JSX.Element {
  // One segmented bar across the panel under the block's header, drawn unlike
  // the value choices below it; the classes carry the inspector's own tab
  // rules over the shared tabs'. The search and the panel's options are in
  // the header above, so the keyboard meets the panel's top in the order it
  // reads.
  return (
    <div className="nx-inspector__tabrow">
      <InspectorTabs tabs={tabs} />
    </div>
  );
}

/** The tabs themselves: one Tab stop, with arrows, Home and End. */
function InspectorTabs({
  tabs,
}: {
  tabs: readonly InspectorTab[];
}): React.JSX.Element {
  return (
    <TabsList className="nx-inspector__tablist">
      {INSPECTOR_TABS.filter(tab => tabs.includes(tab.value)).map(tab => (
        <TabsTrigger
          key={tab.value}
          value={tab.value}
          className="nx-inspector__tab"
        >
          {/* The count is placed from the label, not the equal-width tab. */}
          <span className="nx-inspector__tab-label">
            {tab.label}
            <TabCount tab={tab.value} />
          </span>
        </TabsTrigger>
      ))}
    </TabsList>
  );
}

/**
 * The Content tab's panel, where the block has one; a block without a
 * Content tab mounts none. While a narrower screen size than the base is
 * chosen (Tablet, Phone), it says first that its settings are kept for every
 * screen size, as Style's are not (R-60).
 */
function ContentTabPanel({
  tabs,
  shown,
  onChoose,
  status,
  breakpoint,
  ...content
}: {
  tabs: readonly InspectorTab[];
  shown: string;
  /** Show another tab, from the filter's "2 in Advanced". */
  onChoose: (tab: string) => void;
  /** Where the block is hidden, said at the top of the tab. */
  status: React.ReactNode;
  /** The screen size the canvas shows; absent is the base. */
  breakpoint: BreakpointId | undefined;
} & Omit<
  React.ComponentProps<typeof ContentTab>,
  "onScreen"
>): React.JSX.Element | null {
  if (!tabs.includes("content")) return null;
  return (
    <TabsContent
      value="content"
      forceMount
      hidden={shown !== "content"}
      // No Tab stop of its own: Tab goes from the panel's head to its first
      // control. Every tab has one, and the head names the tab.
      tabIndex={-1}
    >
      {status}
      {(breakpoint ?? BASE_BREAKPOINT) === BASE_BREAKPOINT ? null : (
        <p className="nx-settings-note" data-content-every-size="">
          {EDIT_REACH_WORDS.contentEverySize}
        </p>
      )}
      <FilterNote tab="content" onChoose={onChoose} />
      <ContentTab {...content} onScreen={shown === "content"} />
    </TabsContent>
  );
}

/**
 * The selected block's card: its icon, type, name and lock, and the verbs
 * its menu offers, with the panel's search and its own menu items.
 */
function SelectedBlockCard({
  block,
  editor,
  verbs,
  reasonId,
  editingIn,
  tools,
  panelItems,
}: {
  block: BlockInspection;
  editor: InspectorPanelProps["editor"];
  verbs: InspectorPanelProps["verbs"];
  reasonId: string;
  /** The region edited in place, which the card's title names. */
  editingIn: string | undefined;
  /** The panel's search button, at the end of the head. */
  tools: React.ReactNode;
  /** The panel's own items, in the card's menu. */
  panelItems: React.ReactNode;
}): React.JSX.Element {
  const lock = lockStatusOf(editor.document, block.nodeId, lockViewOf(editor));
  // A picture in a gallery reads by its place there, with a way back to it.
  const inGallery = galleryPictureOf(editor.document, block.nodeId);
  return (
    <BlockCard
      placedIn={
        inGallery === undefined
          ? undefined
          : {
              title: `Picture ${String(inGallery.position)}`,
              within: `in ${inGallery.galleryName}`,
              backLabel: "← Back to the gallery",
              onBack: () => editor.select(inGallery.galleryId),
            }
      }
      inRegion={editingIn}
      icon={block.icon}
      type={block.label}
      name={block.identity.name}
      description={block.description}
      // The head is kept to one line: the description waits behind the ⓘ.
      // A placed component's card keeps its line on view instead, because
      // "used on N pages" tells the author how far an edit reaches.
      descriptionAsHelp={true}
      lock={lock}
      // Withheld while a Layers lock holds the block, its own or one around
      // it: renaming is a change like any other, and the op layer refuses it.
      onRename={
        lock.layers || lock.inheritedFrom !== undefined
          ? undefined
          : name => editor.apply(renameOp(block.nodeId, name))
      }
      onLock={locked => editor.apply(lockOp(block.nodeId, locked))}
      // Held inside a `contentOnly` area, which pins the node's own lock
      // with its design: the save would refuse the change. The one predicate
      // the multi-selection card asks too, so a block's Lock is offered alike
      // however it was selected; inside a block locked in Layers it stays
      // offered, since a change to the lock alone is always allowed.
      lockHeld={
        layersLockChangeable(lock)
          ? undefined
          : "The part it sits in fixes this."
      }
      verbs={verbs}
      reasonId={reasonId}
      tools={tools}
      panelItems={panelItems}
    />
  );
}

function SelectionInspector({
  editor,
  canvasRoot,
  styleState,
  breakpoint,
  cascade,
  previewContainer,
  blocks,
  componentLibrary,
  inspectors,
  verbs,
  contentServices,
  breakpointsStatus = "ready",
  documentSettings,
  customCss,
  added,
  // What only the Style tab reads, carried to it whole.
  ...styleOnly
}: Omit<
  InspectorPanelProps,
  "componentFields" | "componentVariants"
>): React.JSX.Element {
  // Recomputed each render rather than memoised: an inspection is only valid
  // against the document it was read from, and an edit anywhere changes both
  // the document and the values shown.
  // Owned here rather than in the style tab: reading it needs a subscription to
  // the canvas, and the panel that decides which control shows a value should
  // not also hold one. Passed down as an answer, exactly as `cascade` is.
  const canvas = useCanvasReading(canvasRoot, editor.selectedId, {
    document: editor.document,
    state: styleState?.state,
    breakpoint,
    cascade,
    previewContainer,
  });
  const inspection = inspectSelection(
    editor.document,
    editor.selectedId,
    lockViewOf(editor)
  );
  /*
   * Asked beside the block inspection rather than instead of it, and the two
   * cannot both answer: a node is an instance or a registered block, never
   * both, and `inspectSelection` already answers nothing for a type the
   * registry does not hold. Asked here, before the early returns, because the
   * hooks below have to run on every render whichever surface is drawn.
   */
  const instance = selectedInstance(editor, componentLibrary);
  /*
   * The NODE rather than the inspection, because the marker is about stored
   * styles and an inspection describes editable props. `selectedNode` answers
   * for a block the registry does not know as well, which is right here: an
   * unregistered block still has styles, and refusing to say which states carry
   * them would be a worse answer than saying none.
   */
  const styleNode = selectedNode(editor.document, editor.selectedId);

  // Declared before the early returns below, because a hook has to run on
  // every render of this component and "no selection" is one of them.
  const { shown, choose } = useInspectorTab(
    styleState,
    editor.sortFieldAsked?.seq,
    added,
    inspection,
    editor.selection
  );
  // "Find a setting" and "Set here", kept across selections above this.
  const filter = useFilterState();
  const find = useFindShortcut();
  // What the Style tab draws, while it is open, for the target it edits.
  const [reportedStyle, setReportedStyle] = React.useState<
    ReportedStyle | undefined
  >(undefined);

  const commit = React.useCallback(
    (name: string, value: unknown): BlockDocument | null => {
      const id = editor.selectedId;
      if (id === null) return null;
      // Read at commit time rather than closed over: a field committing on
      // blur can fire after another edit has already replaced the node. The
      // document written is answered, for a caller storing it straight away.
      return commitProp(editor, editor.document, id, name, value);
    },
    [editor]
  );

  // The lock reason's id, which every held control points to. Made before
  // the early return, as every hook here is.
  const reasonId = React.useId();
  // The component's own view, when the document is a component.
  const fields = React.useContext(ComponentFieldsContext);
  // Where the panel reads a block's settings from, for the filter and for a
  // setting asked for from outside the panel alike.
  const reading = matchReadingOf({
    styleState,
    breakpoint,
    breakpoints: styleOnly.breakpoints,
    reportedStyle,
    orientation: canvas.orientation,
    editor,
    library: styleOnly.classLibrary,
    customCss,
  });
  // The panel's root, where a setting asked for from a page check is found.
  const root = React.useRef<HTMLDivElement>(null);
  // The panel's top, whose height the Style tab's editing bar sticks under.
  const head = useHeadSize(root);
  useAskedSetting({
    asked: editor.settingAsked,
    nodeId: inspection?.nodeId,
    choose,
    entries: () => entriesOf(editor.document, inspection, reading),
    root,
  });

  const surface = surfaceFor(
    editor,
    instance,
    inspection,
    verbs,
    fields,
    (componentLibrary ?? NO_LIBRARY).definitions,
    canvasRoot,
    documentSettings,
    styleOnly.classLibrary
  );
  // A tabless surface still reaches the host's media library: a component
  // placement's exposed image chooses a file as the Content tab does.
  if ("tabless" in surface) {
    return (
      <ContentServicesContext.Provider value={contentServices}>
        {surface.tabless}
      </ContentServicesContext.Provider>
    );
  }
  const block = surface.block;
  const tabs = inspectorTabsOf(block);
  const match = blockMatch(
    editor.document,
    block,
    filter,
    matchAtFor(block, reading)
  );

  // Where the block is hidden, at the top of every tab; "Change" goes to
  // Hide on from the tabs it is not on.
  const hidden = {
    editor,
    nodeId: block.nodeId,
    breakpoints: styleOnly.breakpoints,
  };

  return (
    // The "/" shortcut is the panel's: from anywhere in it but a text field.
    <div className="nx-inspector" onKeyDown={find.onKeyDown} ref={root}>
      {/*
        Held HERE, so the chosen tab survives a change of selection — an author
        styling one block after another means to stay on Style. This element's
        position does not change, so the state lives across every selection; a
        `key` on the node id would reset it on every click. A block without
        the chosen tab shows its first, and the next block that has the
        chosen one shows it again.
      */}
      <StyleReportContext.Provider value={setReportedStyle}>
        <SettingsMatchProvider value={match}>
          <Tabs
            value={shown}
            onValueChange={choose}
            className="nx-inspector__tabs"
          >
            {/* The panel's top, in reading order and held together at the
                top while a tab scrolls: the block's name with the panel's
                search and its "⋯", the search row while it is open, then the
                tabs. */}
            <div
              className="nx-inspector__head"
              data-inspector-head=""
              ref={head}
            >
              <SelectedBlockCard
                // Keyed by node, so a rename half-typed for one block does
                // not carry to the next.
                key={`${block.nodeId}:card`}
                block={block}
                editor={editor}
                verbs={verbs}
                reasonId={reasonId}
                editingIn={styleOnly.editingIn}
                tools={<SettingsSearchButton opener={find.opener} />}
                panelItems={<PanelOptionItems tab={shown} />}
              />
              <SettingsSearchRow field={find.field} opener={find.opener} />
              <InspectorTabList tabs={tabs} />
            </div>

            {/*
          FORCE-MOUNTED, Content and Advanced both: a field commits on blur
          and the tabs activate on mousedown, before the blur, and Advanced
          holds a draft, so unmounting either threw away what the author
          typed and why a refused row was not saved. HIDDEN here, not by
          Radix, which ties mounting to showing; `hidden` takes it out of the
          accessibility tree as unmounting did. A block without a Content tab
          mounts none.
        */}
            {/* The icon the block's styles give it, which its Icon's "No
                icon" removes. */}
            <BlockStyleIconContext.Provider
              value={blockStyleIcon(
                editor.document,
                block.nodeId,
                styleOnly.classLibrary
              )}
            >
              <ContentTabPanel
                tabs={tabs}
                shown={shown}
                onChoose={choose}
                status={<HiddenStatus {...hidden} onChoose={choose} />}
                breakpoint={breakpoint}
                block={block}
                editor={editor}
                onCommit={commit}
                inspectors={inspectors}
                services={contentServices}
                reasonId={reasonId}
                fields={fields}
                around={{
                  breakpoints: styleOnly.breakpoints,
                  cascade,
                  renderedTag: canvas.tag,
                }}
              />
            </BlockStyleIconContext.Provider>

            <TabsContent value="style" tabIndex={-1}>
              <HiddenStatus {...hidden} onChoose={choose} />
              {/* That the block also has custom CSS, never the CSS: Style
                  draws plain controls only, and links to Advanced for a
                  person who may change it. */}
              <CustomCssStyleLine
                nodeId={block.nodeId}
                hasCustomCss={block.hasCustomCss}
                access={customCss}
                editor={editor}
              />
              <FilterNote tab="style" onChoose={choose} />
              <StyleChangedElsewhere
                styles={editedStyles(reportedStyle, block.nodeId, styleNode)}
                state={styleState}
                breakpoint={breakpoint}
                breakpoints={styleOnly.breakpoints}
                onJumpToBreakpoint={styleOnly.onJumpToBreakpoint}
              />
              {/* The Style tab reaches the host's media library too: the
                  background image picks and uploads as the Content tab does. */}
              <ContentServicesContext.Provider value={contentServices}>
                <StyleTab
                  {...styleOnly}
                  editor={editor}
                  styleNode={styleNode}
                  renderedTag={canvas.tag}
                  rendered={canvas}
                  sideOrientation={canvas.orientation}
                  styleState={styleState}
                  breakpoint={breakpoint}
                  cascade={cascade}
                  previewContainer={previewContainer}
                  verbs={verbs}
                />
              </ContentServicesContext.Provider>
            </TabsContent>

            <TabsContent
              value="advanced"
              forceMount
              hidden={shown !== "advanced"}
              tabIndex={-1}
            >
              {/* No "Change" here: Hide on is on this tab. */}
              <HiddenStatus {...hidden} />
              <FilterNote tab="advanced" onChoose={choose} />
              <AdvancedTab
                block={block}
                editor={editor}
                onCommit={commit}
                services={contentServices}
                blocks={blocks}
                onScreen={shown === "advanced"}
                reasonId={reasonId}
                fields={fields}
                breakpoints={styleOnly.breakpoints}
                breakpoint={breakpoint}
                breakpointsStatus={breakpointsStatus}
                customCss={customCss}
              />
            </TabsContent>
          </Tabs>
        </SettingsMatchProvider>
      </StyleReportContext.Provider>
    </div>
  );
}

/**
 * Where the panel reads a block's settings from, from what the panel holds:
 * the state and device edited, what the Style tab reported drawing, and
 * whether Advanced draws Custom CSS, where it alone is found and counted.
 */
function matchReadingOf({
  styleState,
  customCss,
  ...held
}: Omit<MatchReading, "state" | "offersCustomCss"> & {
  readonly styleState: StyleStateBinding | undefined;
  readonly customCss: InspectorPanelProps["customCss"];
}): MatchReading {
  return {
    ...held,
    state: styleState?.state,
    offersCustomCss: customCss !== undefined,
  };
}

/**
 * The styles the Style tab edits for the block: a shared style's own values
 * while one is edited, as the tab reported them; the block's otherwise.
 */
function editedStyles(
  reported: ReportedStyle | undefined,
  nodeId: string,
  node: { readonly styles?: unknown } | null | undefined
): unknown {
  return reported?.nodeId === nodeId ? reported.styles : node?.styles;
}

/**
 * Where else the selected block holds styles, under Style while Set here
 * is on: by device at the edited state, by state at the edited device.
 */
function StyleChangedElsewhere({
  styles,
  state,
  breakpoint,
  breakpoints,
  onJumpToBreakpoint,
}: {
  styles: unknown;
  state: StyleStateBinding | undefined;
  breakpoint: BreakpointId | undefined;
  breakpoints: BreakpointSet | undefined;
  onJumpToBreakpoint: ((breakpoint: BreakpointId) => void) | undefined;
}): React.JSX.Element | null {
  const { onlyChanged } = useFilterState();
  if (!onlyChanged || styles === undefined) return null;
  const devices = [
    BASE_BREAKPOINT,
    ...(breakpoints?.viewport ?? [])
      .map(each => each.id)
      .filter(id => id !== BASE_BREAKPOINT),
  ];
  const counts = changedElsewhere(
    styles as StoredStyles | undefined,
    {
      state: state?.state ?? "base",
      device: breakpoint ?? BASE_BREAKPOINT,
    },
    {
      devices: devices.map(id => ({
        id,
        label: breakpointLabel(breakpoints, id),
      })),
      states: STYLE_STATES.map(id => ({ id, label: stateLabel(id) })),
    }
  );
  return (
    <ChangedElsewhere
      devices={counts.devices}
      states={counts.states}
      onDevice={onJumpToBreakpoint}
      onState={showState(state?.onChange)}
    />
  );
}

/** A link's way to show a state, where the host lets the panel change it. */
function showState(
  onChange: ((state: StyleState) => void) | undefined
): ((id: string) => void) | undefined {
  return onChange === undefined ? undefined : id => onChange(id as StyleState);
}

/**
 * What the filter keeps of the selected block: its settings on every tab,
 * read from the same inspections the tabs draw. Read only while a filter is
 * on, so an unfiltered panel builds no index.
 */
function blockMatch(
  document: BlockDocument,
  block: BlockInspection,
  filter: SettingsFilter,
  at: MatchAt
): SettingsMatch {
  if (!filtering(filter)) return settingsMatch([], filter);
  return settingsMatch(blockEntries(document, block, at), filter);
}

/**
 * The selected block's settings on every tab, read from the same inspections
 * the tabs draw: what the filter keeps from, and where a setting asked for
 * from outside the panel is drawn.
 */
function blockEntries(
  document: BlockDocument,
  block: BlockInspection,
  at: MatchAt
): SettingEntry[] {
  const { sections, parent, family } = styleOfBlock(document, block, at);
  const node = findNode(document.nodes, block.nodeId);
  // What the open Style tab reported drawing, or nothing reported.
  const reported: Partial<ReportedStyle> = at.reported ?? {};
  const shared = reported.shared === true;
  const drawn = drawnSections(sections, shared ? undefined : node, reported);
  const style = styleEntries(
    sections,
    block,
    shortcutsAt(node, at),
    parent,
    at.flow,
    // Whether Arrange owns the space rows, as the open Style tab reads it.
    reported.arranges,
    // What the author added there, and what stays where it was drawn.
    { added: reported.added, kept: reported.kept },
    // Where the open Style tab draws the Width field.
    reported.widthPlace,
    family
  );
  return [
    ...contentEntries(block, node, at.breakpoints),
    // Arrange, drawn above Layout's rows.
    ...arrangeEntries(drawn, sections, node?.type),
    ...style,
    // The Text section's "Text style", drawn above its rows.
    ...textStyleEntries(
      node,
      at.library,
      drawn.find(section => section.key === TEXT_SECTION),
      shared
    ),
    ...advancedEntries(block, node, at.offersCustomCss),
    // The "Applied style" row, drawn under the Style tab's bar.
    ...blockStyleEntries(at.editor, at.library),
  ];
}

/**
 * The sections as the Style tab draws them, placed by the one rule it places
 * them by: where Arrange and the Text style picker are drawn. `owner` is the
 * block whose type places them, none while a shared style is edited.
 */
function drawnSections(
  sections: Parameters<typeof arrangeCssProperties>[0],
  owner: { readonly type: string } | undefined,
  reported: Partial<ReportedStyle>
): ReturnType<typeof arrangeCssProperties>["sections"] {
  return arrangeCssProperties(sections, {
    blockType: owner?.type,
    arranges: reported.arranges,
    added: reported.added,
    kept: reported.kept,
  }).sections;
}

/** The Style tab's Text section, whose lead is the Text style picker. */
const TEXT_SECTION = "typography";

/** Where the selected block is edited, for what the filter keeps of it. */
/** What the panel holds that a block's settings are read against. */
interface MatchReading
  extends Pick<
    MatchAt,
    | "state"
    | "breakpoint"
    | "breakpoints"
    | "editor"
    | "library"
    | "offersCustomCss"
  > {
  /** What the Style tab reported drawing, for whichever block it was. */
  reportedStyle: ReportedStyle | undefined;
  /** Which way the block's lines run, as the canvas measured it. */
  orientation: ReturnType<typeof useCanvasReading>["orientation"];
}

/** Where the panel reads a block's settings from, for the filter and an ask alike. */
function matchAtFor(block: BlockInspection, reading: MatchReading): MatchAt {
  const { reportedStyle, orientation, ...at } = reading;
  return {
    ...at,
    reported:
      reportedStyle?.nodeId === block.nodeId ? reportedStyle : undefined,
    // What Inside its parent's Width and Height are sized by.
    flow: {
      writingMode: orientation?.writingMode ?? "horizontal-tb",
      rtl: orientation?.direction === "rtl",
    },
  };
}

/** The shown block's settings on every tab, or none while it shows none. */
function entriesOf(
  document: BlockDocument,
  block: BlockInspection | null,
  reading: MatchReading
): SettingEntry[] {
  return block === null
    ? []
    : blockEntries(document, block, matchAtFor(block, reading));
}

interface MatchAt {
  state: StyleState | undefined;
  breakpoint: BreakpointId | undefined;
  breakpoints: BreakpointSet | undefined;
  /** What the Style tab draws, while it is open, for its target. */
  reported: ReportedStyle | undefined;
  flow: PlainFlow;
  /** The editor and the site's library, which the Block style tiles read. */
  editor: EditorState;
  library: InspectorPanelProps["classLibrary"];
  /** Whether Advanced draws Custom CSS for this person. */
  offersCustomCss: boolean;
}

/**
 * The Style tab's own sections while it is open: the target it edits may be
 * a shared style. Closed, it edits the block, read here the same way. With
 * them, what "Inside its parent" offers, as the inspection answers it: none
 * for a style edited on its own, which sits in no parent.
 */
function styleOfBlock(
  document: BlockDocument,
  block: BlockInspection,
  at: MatchAt
): {
  sections: ReportedStyle["sections"];
  parent: ReportedStyle["parent"];
  family: ReportedStyle["family"];
} {
  const { reported } = at;
  if (reported !== undefined) {
    return {
      sections: reported.sections,
      parent: reported.parent,
      family: reported.family,
    };
  }
  const inspected = inspectStyle(document, block.nodeId, {
    state: at.state ?? "base",
    breakpoint: at.breakpoint ?? BASE_BREAKPOINT,
  });
  return {
    sections: inspected?.sections ?? [],
    parent: inspected?.parent,
    family: inspected?.family,
  };
}

/**
 * The block's own shortcuts at the edited address, or none while a shared
 * style is edited: only the block's own draw them.
 */
function shortcutsAt(
  node: BlockNode | undefined,
  at: MatchAt
): Parameters<typeof styleEntries>[2] {
  if (at.reported?.shared === true) return undefined;
  return {
    node,
    at: {
      state: at.state ?? "base",
      breakpoint: at.breakpoint ?? BASE_BREAKPOINT,
    },
  };
}
