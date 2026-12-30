/**
 * The inspector while a look is edited on its own, from the Design panel's
 * Block looks group, with no block selected: the look's name, a bar that says
 * who an edit reaches and how to go back, and the Style controls bound to the
 * look.
 *
 * The bar carries the same State switch a block's Style tab has (Normal,
 * Hover, Focus, Pressed) and names the device the top bar edits, so a look's
 * hover and other states, at each device, are set where its normal values
 * are. The choice is the look editor's own, held per look: no block is
 * selected while a look is edited, so the host's choice, which is what the
 * selected block shows on the canvas, stays Normal.
 *
 * The controls are the Style tab's own, read and written as a shared style
 * is. They are drawn over a stand-in editor holding one block of the look's
 * type, so they offer what that block type supports; it takes no page edit,
 * so nothing the controls do can reach the page except through the look.
 *
 * A look has no element of its own on the canvas, so its sides and corners
 * are named in the site's own direction, read from the canvas root: the same
 * Top, Right, Bottom, Left box a block of that site shows, mirrored on a
 * right-to-left site.
 *
 * @module look-inspector
 * @experimental Settles with the Design panel's Block looks group.
 */

import {
  BASE_BREAKPOINT,
  type BlockDocument,
  type BlockNode,
  type BreakpointId,
  type BreakpointSet,
  type NamedClass,
  type StyleState,
} from "@nextlyhq/blocks-engine";
import { ArrowLeft } from "lucide-react";
import * as React from "react";

import { useSiteOrientation } from "../canvas/use-canvas-reading";
import { SHARED_STYLE_EDITOR_WORDS } from "../glossary/editor-words";
import { blockLabel } from "../panels/add/inserter";
import {
  isSharedLook,
  lookReachWords,
  SHARED_LOOK_TYPE,
  type BlockLookRow,
  type LookKey,
} from "../panels/design/block-look-rows";
import { deviceLabel } from "../shell/breakpoint-switcher";
import type { SampleEdit, SampleRender } from "../specimen/sample-document";
import { StyleSample } from "../specimen/style-sample";
import type { EditorState } from "../store/editor-state";
import { sharedStyleRows } from "../styles/shared-style-library";

import {
  overStandIn,
  STAND_IN_ID,
  useSampleReading,
  useStandInCascade,
} from "./look-stand-in";
import { StateLine } from "./style-inspector/editing-bar";
import { lookReach, markLookReach } from "./style-inspector/look-reach";
import { RenderedLengths } from "./style-inspector/rendered-lengths";
import { StyleStateField } from "./style-inspector/state-switcher";
import {
  StyleIconEditingContext,
  useStyleIconEditing,
  type StyleIconEditing,
} from "./style-inspector/style-icon-fields";
import {
  StyleInspectorPanel,
  type StyleInspectorPanelProps,
} from "./style-inspector/style-inspector-panel";
import { breakpointLabel } from "./style-inspector/style-provenance-indicators";
import {
  styleWearers,
  useLookTarget,
  type SharedStylesHost,
  type StyleTarget,
} from "./style-inspector/style-target";

/** What the host lends the inspector while a look is edited on its own. */
export interface LookEditing {
  /** The look being edited, by its id and block type. */
  readonly look: LookKey;
  /** Leave look editing, back to editing blocks. */
  readonly onExit: () => void;
}

export interface LookInspectorProps
  extends Omit<
    StyleInspectorPanelProps,
    "editor" | "target" | "sideOrientation" | "state"
  > {
  readonly editor: EditorState;
  readonly look: BlockLookRow;
  readonly host: SharedStylesHost | undefined;
  readonly onExit: () => void;
  /** The site's class library, which decides the look each block wears. */
  readonly library: readonly NamedClass[];
  /**
   * The canvas, where the blocks the edit reaches are marked, and whose root
   * says which way the site runs.
   */
  readonly canvasRoot?: HTMLElement | null;
  /**
   * The canvas's render inputs, which the look's sample is compiled from.
   * Absent, no sample is drawn.
   */
  readonly sampleRender?: SampleRender | undefined;
}

/** The style's icon as its sample draws it, or nothing for none. */
function iconOf(editing: StyleIconEditing | undefined): {
  icon?: string;
  iconPlace?: "before" | "after";
} {
  if (editing?.icon === undefined) return {};
  return {
    icon: editing.icon,
    ...(editing.iconPlace === undefined
      ? {}
      : { iconPlace: editing.iconPlace }),
  };
}

/**
 * A shared style as the style editor edits it: its row, as a look of no
 * block type, or `undefined` once it is gone from the site's styles.
 */
export function sharedLookRow(
  library: readonly NamedClass[],
  id: string
): BlockLookRow | undefined {
  const row = sharedStyleRows(library, new Set()).find(
    each => each.id === id && each.look !== true && each.text !== true
  );
  return row === undefined
    ? undefined
    : {
        ...row,
        blockType: SHARED_LOOK_TYPE,
        own: false,
        sharedId: false,
        starred: false,
        hidden: false,
      };
}

/**
 * The block a shared style worn by nothing on the page is drawn on: a Box,
 * which its sample fills with a heading and text, so a style of a box's
 * ground, border or spacing and one of its text both show.
 */
const SHARED_SAMPLE_TYPE = "core/box";

/** What a shared style's edit reaches, in the bar's words: "every block". */
const SHARED_LOOK_TITLE = SHARED_STYLE_EDITOR_WORDS.block;

/** What a shared style is, under its name. */
const SHARED_LOOK_KIND = SHARED_STYLE_EDITOR_WORDS.kind;

/** Why an own look whose id another entry in the library carries is held. */
const SHARED_ID_REASON =
  "Another block style or shared style on this site has the same id, so this one can't be edited here. Give one of them its own name in your site's code.";

/**
 * The editor the controls read: one block of the look's type, selected, and
 * no page edit taken, so a control that would write the block writes nothing.
 */
function standInEditor(editor: EditorState, blockType: string): EditorState {
  const node: BlockNode = {
    id: STAND_IN_ID,
    type: blockType,
    version: 1,
    props: {},
  };
  const document: BlockDocument = { ...editor.document, nodes: [node] };
  return {
    ...editor,
    document,
    selectedId: STAND_IN_ID,
    selection: {
      ...editor.selection,
      ids: [STAND_IN_ID],
      primary: STAND_IN_ID,
    },
    select: () => {},
    apply: () => null,
    applyAll: () => null,
  };
}

/**
 * What an edit to the look changes, under the bar's first line: every block
 * of the type for its own look, which every other look is laid on, and every
 * block of the type using it for any other.
 */
function lookChangeWords(look: BlockLookRow, title: string): string {
  return look.own
    ? `Changes every ${title} on every page. Where another block style, a shared style or the block's own values set something, they win.`
    : `Changes every ${title} using ${look.name}, on every page`;
}

/**
 * The controls on the tint a block's Style tab draws them on while a state
 * other than Normal is edited; the bar above them names the state.
 */
function StateTint({
  state,
  children,
}: {
  readonly state: StyleState;
  readonly children: React.ReactNode;
}): React.JSX.Element {
  return (
    <div className="nx-style-tab__body" data-state={state}>
      {children}
    </div>
  );
}

/** The device an edit lands on, named as the top bar's switcher names it. */
function editedDevice(
  breakpoints: BreakpointSet | undefined,
  breakpoint: BreakpointId | undefined
): string {
  const id = breakpoint ?? BASE_BREAKPOINT;
  return deviceLabel(breakpoints, id) ?? breakpointLabel(breakpoints, id);
}

/**
 * Which state the look editor edits, for the look open now: a look opened
 * afresh, another one chosen, or one returned to starts at Normal. The
 * choice is replaced as soon as another look is open, during that render,
 * so a look left at Hover never comes back at Hover.
 */
function useLookState(
  look: LookKey
): readonly [StyleState, (state: StyleState) => void] {
  const key = JSON.stringify([look.blockType, look.id]);
  const [chosen, setChosen] = React.useState<{
    readonly key: string;
    readonly state: StyleState;
  }>({ key, state: "base" });
  if (chosen.key !== key) setChosen({ key, state: "base" });
  const choose = React.useCallback(
    (state: StyleState) => setChosen({ key, state }),
    [key]
  );
  return [chosen.key === key ? chosen.state : "base", choose];
}

/**
 * Where the look's edit lands: the device the top bar edits, and the State
 * switch, its dots read from the look's own styles, so a state is marked
 * where the look sets something; and, off Normal, the line naming the state
 * with the way back to Normal.
 */
function LookPlace({
  state,
  onState,
  styles,
  blockType,
  breakpoints,
  breakpoint,
}: {
  readonly state: StyleState;
  /** The look's block type, which decides whether Disabled is offered. */
  readonly blockType: string;
  readonly onState: (state: StyleState) => void;
  readonly styles: BlockLookRow["styles"] | undefined;
  readonly breakpoints: BreakpointSet | undefined;
  readonly breakpoint: BreakpointId | undefined;
}): React.JSX.Element {
  return (
    <>
      <p className="nx-look-bar__place">
        <span className="nx-look-bar__device">
          {editedDevice(breakpoints, breakpoint)}
        </span>
        <StyleStateField
          state={state}
          onSelect={onState}
          node={
            styles === undefined
              ? { type: blockType }
              : { styles, type: blockType }
          }
          breakpoints={breakpoints}
        />
      </p>
      {/* "Editing Hover · Back to Normal", as a block's editing bar says it. */}
      <StateLine state={state} onBackToNormal={() => onState("base")} />
    </>
  );
}

/** Marks on the canvas the blocks `reached` names, while it is shown. */
function useReachMarks(
  canvasRoot: HTMLElement | null | undefined,
  reached: ReadonlySet<string>
): void {
  // Keyed as JSON, which spells any id.
  const reachKey = JSON.stringify([...reached]);
  React.useEffect(() => {
    if (canvasRoot === null || canvasRoot === undefined) return;
    markLookReach(canvasRoot, new Set(JSON.parse(reachKey) as string[]));
    return () => markLookReach(canvasRoot, null);
  }, [canvasRoot, reachKey]);
}

/**
 * What the edited style is judged and drawn by, and what the bar calls the
 * blocks it reaches. A block style: its type. A shared style, opened from
 * Design's Shared styles: the blocks on the page wearing it, as one edited
 * from a block is judged, drawn on the first of them, or on a Box holding a
 * heading and text while none does. The blocks the edit reaches are marked
 * on the canvas meanwhile, over the page as the canvas draws it, components
 * composed in, so a block a placement draws is marked too.
 */
function useEditedStyle(
  editor: EditorState,
  look: BlockLookRow,
  library: readonly NamedClass[],
  target: StyleTarget | undefined,
  canvasRoot: HTMLElement | null | undefined
): {
  readonly judged: StyleTarget | undefined;
  readonly sampleType: string;
  readonly title: string;
  /** What a shared style is, under its name; a block style says its type. */
  readonly kind: string | undefined;
} {
  const shared = isSharedLook(look);
  const page = editor.composed() ?? editor.document;
  const wearers = React.useMemo(
    () => (shared ? styleWearers(page, library, look.id) : undefined),
    [shared, page, library, look.id]
  );
  useReachMarks(
    canvasRoot,
    wearers === undefined ? lookReach(page, library, look) : wearers.ids
  );
  const wornBy = wearers?.types;
  if (!shared) {
    return {
      judged: target,
      sampleType: look.blockType,
      title: blockLabel(look.blockType),
      kind: undefined,
    };
  }
  return {
    judged: target?.kind === "shared" ? { ...target, wornBy } : target,
    sampleType: wornBy?.[0] ?? SHARED_SAMPLE_TYPE,
    title: SHARED_LOOK_TITLE,
    kind: SHARED_LOOK_KIND,
  };
}

/**
 * The style the sample draws, one value per change of the values edited, so
 * the sample compiles again only when they change; nothing while the style
 * can't be read.
 */
function useSampleEdit(
  look: BlockLookRow,
  sampleType: string,
  target: StyleTarget | undefined,
  /** A block style's icon, which its sample draws. */
  iconEditing: StyleIconEditing | undefined
): SampleEdit | undefined {
  const workingStyles =
    target?.kind === "shared" ? target.style.styles : undefined;
  return React.useMemo(
    () =>
      workingStyles === undefined
        ? undefined
        : {
            id: look.id,
            blockType: sampleType,
            own: look.own,
            styles: workingStyles,
            ...iconOf(iconEditing),
          },
    [look.id, sampleType, look.own, workingStyles, iconEditing]
  );
}

/** The element the sample's block is drawn as, where it is drawn. */
function renderedTagOf(tag: string | undefined): { renderedTag?: string } {
  return tag === undefined ? {} : { renderedTag: tag };
}

/**
 * What the look's controls edit: the look, held where it is an own look
 * whose id another look or shared style carries, since a write by id would
 * reach both; the bar then says why, and nothing is written.
 */
function heldTarget(
  read: StyleTarget | undefined,
  look: BlockLookRow
): StyleTarget | undefined {
  return read !== undefined && read.kind === "shared" && look.sharedId
    ? { ...read, readOnly: SHARED_ID_REASON }
    : read;
}

export function LookInspector({
  editor,
  look,
  host,
  onExit,
  library,
  canvasRoot,
  sampleRender,
  ...style
}: LookInspectorProps): React.JSX.Element {
  const read = useLookTarget(look, host);
  const [state, setState] = useLookState(look);
  const target = heldTarget(read, look);
  const { judged, sampleType, title, kind } = useEditedStyle(
    editor,
    look,
    library,
    target,
    canvasRoot
  );
  const stand = React.useMemo(
    () => standInEditor(editor, sampleType),
    [editor, sampleType]
  );
  // The site's direction names the look's sides, as a block's box names its
  // own. Re-read on the signals that can restyle the page.
  const sideOrientation = useSiteOrientation(canvasRoot, {
    document: editor.document,
    state,
    breakpoint: style.breakpoint,
    cascade: style.cascade,
    previewContainer: style.previewContainer,
  });
  // The style's icon and its place, which its Style › Icon sets and its
  // sample draws: a block style's, for a block type with an icon of its own.
  const iconEditing = useStyleIconEditing({
    id: look.id,
    blockType: look.blockType,
    library,
    editClasses: host?.editClasses,
    target,
  });
  const sampleEdit = useSampleEdit(look, sampleType, target, iconEditing);
  // What each empty field inherits: the canvas's compile of a block the
  // style is drawn on, with the values being edited, as the sample is; and
  // the sizes the sample's block is drawn at, for a size read from a
  // variable.
  const standIn = useStandInCascade(
    sampleRender,
    sampleEdit,
    isSharedLook(look)
  );
  const [root, setRoot] = React.useState<HTMLElement | null>(null);
  const sampled = useSampleReading(root, state);
  return (
    <div
      ref={setRoot}
      className="nx-inspector nx-look-inspector"
      data-look={look.id}
    >
      <div className="nx-look-inspector__head">
        <span className="nx-look-inspector__name">{look.name}</span>
        <span className="nx-look-inspector__kind">
          {kind ?? `A block style for ${title} blocks`}
        </span>
      </div>
      <LookBar
        look={look}
        title={title}
        onExit={onExit}
        readOnly={target?.kind === "shared" ? target.readOnly : undefined}
        place={
          <LookPlace
            state={state}
            onState={setState}
            styles={target?.kind === "shared" ? target.style.styles : undefined}
            blockType={look.blockType}
            breakpoints={style.breakpoints}
            breakpoint={style.breakpoint}
          />
        }
      />
      {/* Under the bar, the look drawn on its block in each state, from the
          values being edited, before the controls that change them. */}
      <LookSample
        name={look.name}
        edit={sampleEdit}
        state={state}
        breakpoints={style.breakpoints}
        breakpoint={style.breakpoint}
        inputs={sampleRender}
        canvasRoot={canvasRoot}
      />
      {target === undefined ? (
        <p className="nx-inspector__note">
          {
            "This block style can't be changed here: the site's shared styles aren't available."
          }
        </p>
      ) : (
        <StateTint state={state}>
          {/* The style's own icon, in Style › Icon, for a block type with one. */}
          <StyleIconEditingContext.Provider value={iconEditing}>
            <RenderedLengths.Provider value={sampled.lengths}>
              <StyleInspectorPanel
                {...style}
                state={state}
                editor={stand}
                {...overStandIn(judged, standIn)}
                {...renderedTagOf(sampled.tag)}
                sideOrientation={sideOrientation}
              />
            </RenderedLengths.Provider>
          </StyleIconEditingContext.Provider>
        </StateTint>
      )}
    </div>
  );
}

/** The style's sample, while it can be read and the host hands its inputs. */
function LookSample({
  name,
  edit,
  state,
  breakpoints,
  breakpoint,
  inputs,
  canvasRoot,
}: {
  readonly name: string;
  readonly edit: SampleEdit | undefined;
  readonly state: StyleState;
  readonly breakpoints: BreakpointSet | undefined;
  readonly breakpoint: BreakpointId | undefined;
  readonly inputs: SampleRender | undefined;
  readonly canvasRoot: HTMLElement | null | undefined;
}): React.JSX.Element | null {
  if (edit === undefined || inputs === undefined) return null;
  return (
    <StyleSample
      name={name}
      edit={edit}
      state={state}
      breakpoint={breakpoint}
      device={editedDevice(breakpoints, breakpoint)}
      inputs={inputs}
      canvasRoot={canvasRoot}
    />
  );
}

/**
 * The bar above the controls: which look is edited and who the edit reaches,
 * what it changes, and the way back to editing blocks. Esc goes back too.
 */
function LookBar({
  look,
  title,
  onExit,
  readOnly,
  place,
}: {
  readonly look: BlockLookRow;
  readonly title: string;
  readonly onExit: () => void;
  /** Why the look's values can't be changed, when they can't. */
  readonly readOnly: string | undefined;
  /** The device and the State switch the edit lands on. */
  readonly place: React.ReactNode;
}): React.JSX.Element {
  return (
    <div
      className="nx-look-bar"
      // Where the state line's "Back to Normal" finds the State chip.
      data-edit-reach-home=""
      role="group"
      aria-label={`Editing ${look.name}`}
      onKeyDown={event => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        onExit();
      }}
    >
      <p className="nx-look-bar__line">
        <span className="nx-look-bar__label">Editing</span>{" "}
        <span className="nx-look-bar__chip">{look.name}</span>{" "}
        <span className="nx-look-bar__reach">
          {`· ${lookReachWords(look, title)}`}
        </span>
      </p>
      <p className="nx-look-bar__note">{lookChangeWords(look, title)}</p>
      {place}
      {/* The controls below are held: the bar says why, as the editing bar
          does for a shared style the block wears. */}
      {readOnly === undefined ? null : (
        <p className="nx-look-bar__held" role="note">
          {readOnly}
        </p>
      )}
      <button type="button" className="nx-look-bar__back" onClick={onExit}>
        <ArrowLeft aria-hidden="true" size={12} />
        Back to block editing
        <kbd className="nx-look-bar__key">Esc</kbd>
      </button>
    </div>
  );
}
