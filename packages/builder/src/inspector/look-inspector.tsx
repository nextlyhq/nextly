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
  getBlock,
  type BlockDocument,
  type BlockNode,
  type BreakpointId,
  type BreakpointSet,
  type NamedClass,
  type NodeStyles,
  type StyleState,
} from "@nextlyhq/blocks-engine";
import type { PageStyleCascade } from "@nextlyhq/blocks-react";
import { ArrowLeft } from "lucide-react";
import * as React from "react";

import { useSiteOrientation } from "../canvas/use-canvas-reading";
import type { EditorState } from "../editor-state";
import { blockLabel } from "../panels/add/inserter";
import {
  lookReachWords,
  type BlockLookRow,
  type LookKey,
} from "../panels/design/block-look-rows";
import { deviceLabel } from "../shell/breakpoint-switcher";

import { stateLookLine } from "./style-inspector/editing-bar";
import { lookReach, markLookReach } from "./style-inspector/look-reach";
import { StyleStateField } from "./style-inspector/state-switcher";
import {
  StyleInspectorPanel,
  type StyleInspectorPanelProps,
} from "./style-inspector/style-inspector-panel";
import { breakpointLabel } from "./style-inspector/style-provenance-indicators";
import {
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
  /**
   * The page's own cascade compile, asked of another document: the same
   * compile, context and site the canvas is drawn with. Given, the look's
   * controls show what each empty field inherits, read from one block of
   * the look's type carrying the values being edited (`standInDocument`).
   * Absent, they show no inherited value, which is the honest answer for a
   * host that can't compile.
   */
  readonly trace?: (document: BlockDocument) => PageStyleCascade | undefined;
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
  /** The host's compile, for what the look's empty fields inherit. */
  readonly trace?: LookEditing["trace"];
}

/** Why an own look whose id another entry in the library carries is held. */
const SHARED_ID_REASON =
  "Another look or shared style on this site has the same id, so this one can't be edited here. Give one of them its own name in your site's code.";

/** The stand-in block's id, which no document block can share. */
const STAND_IN_ID = "nx-look-stand-in";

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
 * One block of a look's type for the host to compile as it compiles the
 * page: what a block wearing the look draws. A worn look's working values
 * are its own, rather than worn as a class, so a value set here reads as
 * set here, and one set in another state as that state ("Normal"), by the
 * rules a block's own values are read by; a class and a block's own values
 * outrank the type's defaults alike. It wears no look, and its props are
 * the type's own example, as a new block's are.
 */
function standInDocument(
  page: Pick<BlockDocument, "formatVersion" | "kind">,
  blockType: string,
  styles: NodeStyles
): BlockDocument {
  const definition = getBlock(blockType);
  return {
    formatVersion: page.formatVersion,
    kind: page.kind,
    nodes: [
      {
        id: STAND_IN_ID,
        type: blockType,
        // The type's own version, since its props are the type's own now:
        // a version below it would run their migrations over them again.
        version: definition?.version ?? 1,
        props: {
          ...(definition?.defaultProps as Record<string, unknown> | undefined),
          ...(definition?.example.props as Record<string, unknown> | undefined),
        },
        styles,
      },
    ],
  };
}

/**
 * The cascade the look's controls read: the host's compile of the stand-in,
 * or `undefined` while the host lends none. Without the rules of any class,
 * since the stand-in wears none: the only one reaching it would be the
 * type's ★ look, which reaches blocks wearing no look, and a block wearing
 * the edited look is not one of them (nor is the type's own look, which
 * every other look is laid over).
 */
function useStandInCascade(
  trace: LookEditing["trace"],
  page: Pick<BlockDocument, "formatVersion" | "kind">,
  blockType: string,
  styles: NodeStyles | undefined
): PageStyleCascade | undefined {
  // Compiled again only when the look's values or the host's compile move,
  // not on every edit to the page beside it.
  const { formatVersion, kind } = page;
  return React.useMemo(() => {
    if (trace === undefined || styles === undefined) return undefined;
    const traced = trace(
      standInDocument({ formatVersion, kind }, blockType, styles)
    );
    if (traced === undefined) return undefined;
    return {
      ...traced,
      entries: traced.entries.filter(entry => entry.origin.kind !== "class"),
    };
  }, [trace, formatVersion, kind, blockType, styles]);
}

/**
 * The values the stand-in carries as its own: a worn look's working values.
 * The type's own look carries none: the page's compile lays it over the
 * type's defaults, in their tier, as it does for every block of the type,
 * and the values it would carry would outrank the defaults it is laid in.
 * `undefined` while the look can't be read.
 */
function standInStyles(
  look: BlockLookRow,
  target: StyleTarget | undefined
): NodeStyles | undefined {
  if (target?.kind !== "shared") return undefined;
  return look.own ? NO_STYLES : target.style.styles;
}

/** No values, as one value rather than a fresh object each render. */
const NO_STYLES: NodeStyles = Object.freeze({});

/**
 * What the look's controls edit and read: the look, read over the stand-in
 * carrying its values while the host compiles one, so the stand-in's
 * provenance is the look's; else the look alone, with the page's cascade.
 */
function overStandIn(
  target: StyleTarget,
  standIn: PageStyleCascade | undefined,
  own: boolean
): { target: StyleTarget; cascade?: PageStyleCascade } {
  if (standIn === undefined || target.kind !== "shared") return { target };
  return {
    target: { ...target, standIn: own ? "own" : "worn" },
    cascade: standIn,
  };
}

/**
 * What an edit to the look changes, under the bar's first line: every block
 * of the type for its own look, which every other look is laid on, and every
 * block of the type using it for any other.
 */
function lookChangeWords(look: BlockLookRow, title: string): string {
  return look.own
    ? `Changes every ${title} on every page. Where another look, a shared style or the block's own values set something, they win.`
    : `Changes every ${title} using ${look.name} on every page`;
}

/**
 * The controls on the tint a block's Style tab draws them on, under the line
 * that names the state while one other than Normal is edited.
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
      {state === "base" ? null : (
        <p className="nx-style-tab__state-line" data-editing-state-line="">
          {stateLookLine(state)}
        </p>
      )}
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
 * where the look sets something.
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
  );
}

export function LookInspector({
  editor,
  look,
  host,
  onExit,
  library,
  canvasRoot,
  trace,
  ...style
}: LookInspectorProps): React.JSX.Element {
  const read = useLookTarget(look, host);
  const [state, setState] = useLookState(look);
  // An own look whose id another look or shared style carries is held: a
  // write by id would reach both, so the bar says why and nothing is written.
  const target =
    read !== undefined && read.kind === "shared" && look.sharedId
      ? { ...read, readOnly: SHARED_ID_REASON }
      : read;
  // The blocks on this page the edit reaches, marked while the look is edited.
  // Over the page as the canvas draws it, components composed in, so a block
  // a placement draws is marked too. Keyed as JSON, which spells any id.
  const reachKey = JSON.stringify([
    ...lookReach(editor.composed() ?? editor.document, library, look),
  ]);
  React.useEffect(() => {
    if (canvasRoot === null || canvasRoot === undefined) return;
    markLookReach(canvasRoot, new Set(JSON.parse(reachKey) as string[]));
    return () => markLookReach(canvasRoot, null);
  }, [canvasRoot, reachKey]);
  const stand = React.useMemo(
    () => standInEditor(editor, look.blockType),
    [editor, look.blockType]
  );
  // What each empty field inherits, from the host's compile of a block
  // carrying the values being edited.
  const standIn = useStandInCascade(
    trace,
    editor.document,
    look.blockType,
    standInStyles(look, target)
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
  const title = blockLabel(look.blockType);
  return (
    <div className="nx-inspector nx-look-inspector" data-look={look.id}>
      <div className="nx-look-inspector__head">
        <span className="nx-look-inspector__name">{look.name}</span>
        <span className="nx-look-inspector__kind">
          {`A look for ${title} blocks`}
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
      {target === undefined ? (
        <p className="nx-inspector__note">
          {
            "This look can't be changed here: the site's shared styles aren't available."
          }
        </p>
      ) : (
        <StateTint state={state}>
          <StyleInspectorPanel
            {...style}
            state={state}
            editor={stand}
            {...overStandIn(target, standIn, look.own)}
            sideOrientation={sideOrientation}
          />
        </StateTint>
      )}
    </div>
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
