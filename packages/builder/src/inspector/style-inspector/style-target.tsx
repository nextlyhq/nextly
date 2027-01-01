"use client";

/**
 * What the Style tab edits, and the bar that chooses it.
 *
 * A style edit writes to the selected block unless the author has chosen one
 * of the shared styles it wears as the target. The choice is held here, per
 * block (selecting another block returns to "This block"), and handed both to
 * the bar, which shows and changes it, and to the style controls, which read
 * and write the target's values. One holder, so the bar and the controls can
 * never disagree about what an edit changes.
 *
 * The bar's target menu's actions live here too: applying an existing shared
 * style to a block that wears none, "Save as shared style…" (the block verb
 * every menu offers), and each worn style's Detach and Remove, all page edits
 * through the editor.
 *
 * @module style-target
 */

import type {
  BlockDocument,
  BreakpointSet,
  NamedClass,
  NodeStyles,
  SiteTokenSet,
  StyleState,
  TokenMode,
} from "@nextlyhq/blocks-engine";
import { findNode, getBlock, walkNodes } from "@nextlyhq/blocks-engine";
import * as React from "react";

import type { BuilderOp } from "../../op-vocabulary";
import type {
  PageClassBlocks,
  SharedStylesAccess,
} from "../../panels/design/shared-styles-panel";
import { useSurvivingReport } from "../../shell/builder-notices";
import type { EditorState } from "../../store/editor-state";
import type { EditClasses } from "../../styles/block-style-actions";
import { appliedClasses } from "../../styles/class-library";
import { ClassSelector } from "../../styles/class-selector";
import {
  sharedStyleReachSentence,
  type SharedStyleReach,
  type SharedStyleRow,
} from "../../styles/shared-style-library";
import {
  nodeSharedStyles,
  planDetachSharedStyle,
  planRemoveSharedStyle,
  NO_DESIGN_RIGHT,
  type SharedStyleChange,
} from "../../styles/shared-style-target";
import type { CardVerbs } from "../block-card";
import { designReadOnlyReason, lockViewOf } from "../inspector";

import {
  type ApplyOffer,
  type BarOffer,
  EditingBar,
  type EditingBarChip,
  type EditTarget,
} from "./editing-bar";
import { lookLineWords } from "./look-tiles";
import { LookTiles } from "./look-tiles-view";

/**
 * What the host lends the Style tab for shared styles.
 *
 * @experimental Settles with the shared-styles editor.
 */
export interface SharedStylesHost {
  /** Whether the author may change the site's design (`update-site-style`). */
  readonly mayChange: boolean;
  /**
   * Apply one change to a shared style's styles and store them. The host
   * applies it to the styles as they stand after every write it has queued,
   * so two edits made before the first is stored both survive. Resolves to the
   * refusal in words, or `undefined` once stored (or when nothing changed).
   */
  readonly writeStyles: (
    classId: string,
    change: SharedStyleChange
  ) => Promise<string | undefined>;
  /** How widely styles are used across the site, for the target's reach. */
  readonly usage?: SharedStylesAccess["usage"];
  /** The blocks on the open page wearing each style. */
  readonly pageBlocks?: PageClassBlocks;
  /**
   * The whole-list class write, for what a style holds beside its values (a
   * block style's icon). Absent: those can't be changed here.
   *
   * @experimental Settles with button styles that carry an icon.
   */
  readonly editClasses?: EditClasses;
}

/**
 * What the style controls edit.
 *
 * `worn` is every shared style the block wears, so a control can say a value
 * comes from one, or that the block overrides one.
 */
export type StyleTarget =
  | { readonly kind: "block"; readonly worn: readonly SharedStyleRow[] }
  | {
      readonly kind: "shared";
      readonly worn: readonly SharedStyleRow[];
      readonly style: SharedStyleRow;
      /**
       * The block types it is judged by, which rows fit: those of the blocks
       * on the page wearing it. Absent, the edited block's own type (a block
       * style's).
       */
      readonly wornBy?: readonly string[];
      /** Why its values can't be changed, when they can't. */
      readonly readOnly: string | undefined;
      /**
       * Set while the style is edited on its own and the panel's cascade is
       * the page's compile of a stand-in block of its type: the block's
       * provenance is then the style's, so an empty field shows what it
       * inherits and from where. "worn" for a style a block wears, whose
       * values the stand-in carries as its own; "own" for the type's own
       * style, whose values the compile lays over the type's defaults, as
       * it does for every block of the type.
       */
      readonly standIn?:
        | { readonly kind: "worn" }
        | {
            readonly kind: "own";
            /** Each declaration the own style writes, by `declarationKey`. */
            readonly writes: ReadonlySet<string>;
          };
      /** Apply a change to its styles and store it; resolves to the refusal, or nothing. */
      readonly write: (
        change: SharedStyleChange
      ) => Promise<string | undefined>;
    };

/** The words for a locked shared style's values. */
function lockedStyleReason(name: string): string {
  return `${name} is locked. Its properties can't be changed.`;
}

/** Nothing worn, as one value rather than a fresh array each render. */
const NONE: readonly SharedStyleRow[] = Object.freeze([]);

/** No block types, as one value. */
const NO_TYPES: readonly string[] = Object.freeze([]);

/** The blocks on a page wearing a shared style: their ids and their types. */
export interface StyleWearers {
  readonly ids: ReadonlySet<string>;
  readonly types: readonly string[];
}

/**
 * The blocks on a page wearing a shared style, as the page renders a block's
 * classes (`appliedClasses`), components composed in: the one reading of who
 * wears it, from which the blocks an edit reaches and the block types it is
 * judged by are both taken.
 */
export function styleWearers(
  document: BlockDocument,
  library: readonly NamedClass[],
  styleId: string
): StyleWearers {
  const ids = new Set<string>();
  const types = new Set<string>();
  walkNodes(document.nodes, node => {
    if ((node.classes ?? []).length === 0) return;
    if (
      appliedClasses(library, node.classes ?? []).some(
        choice => choice.id === styleId
      )
    ) {
      ids.add(node.id);
      types.add(node.type);
    }
  });
  return { ids, types: [...types] };
}

/**
 * The block types of the blocks on a page wearing a shared style: what a
 * shared style edited from one of them is judged by.
 */
export function wearerTypes(
  document: BlockDocument,
  library: readonly NamedClass[],
  styleId: string
): readonly string[] {
  return styleWearers(document, library, styleId).types;
}

/**
 * The target for the selected block: the chosen shared style while the block
 * still wears it, else the block. Keyed by block, so the choice never travels
 * to the next selection.
 */
export function useStyleTarget(
  editor: EditorState,
  library: readonly NamedClass[] | undefined,
  host: SharedStylesHost | undefined
): {
  target: StyleTarget;
  choose: (id: string | null) => void;
  /**
   * Why the selected block's design is held, or `undefined`: the one
   * reading the target falls back on and the bar holds its chips by, so
   * what an author may choose and where an edit goes cannot disagree.
   */
  held: string | undefined;
} {
  const nodeId = editor.selectedId;
  const [chosen, setChosen] = React.useState<{
    nodeId: string;
    id: string;
  } | null>(null);
  const node =
    nodeId === null ? undefined : findNode(editor.document.nodes, nodeId);
  const worn =
    library === undefined || node === undefined
      ? NONE
      : nodeSharedStyles(library, node.classes ?? []);
  const choose = React.useCallback(
    (id: string | null) => {
      setChosen(id === null || nodeId === null ? null : { nodeId, id });
    },
    [nodeId]
  );
  // A block whose design is held (locked, or inside contentOnly) keeps the
  // block as the target: its shared style's values are its design here, and
  // editing them from this block would change that design all the same. A
  // choice made before the hold landed falls back with it.
  const held =
    nodeId === null
      ? undefined
      : designReadOnlyReason(editor.document, nodeId, lockViewOf(editor));
  const read =
    chosen !== null &&
    chosen.nodeId === nodeId &&
    host !== undefined &&
    held === undefined
      ? worn.find(row => row.id === chosen.id)
      : undefined;
  const queued = useQueuedStyles(read, host);
  const readId = read?.id;
  // Read again only as the page or the library changes, not per render.
  const wornBy = React.useMemo(
    () =>
      readId === undefined || library === undefined
        ? NO_TYPES
        : wearerTypes(editor.composed() ?? editor.document, library, readId),
    [editor, library, readId]
  );
  if (read === undefined || host === undefined || queued === undefined) {
    return { target: { kind: "block", worn }, choose, held };
  }
  return {
    target: {
      kind: "shared",
      worn,
      style: queued.style,
      wornBy,
      readOnly: !host.mayChange
        ? NO_DESIGN_RIGHT
        : read.locked
          ? lockedStyleReason(read.name)
          : undefined,
      write: queued.write,
    },
    choose,
    held,
  };
}

/**
 * The target for a look edited on its own, with no block selected: the look,
 * read and written as a shared style is, its edits queued the same way.
 * `undefined` while there is no look, or no host to store it.
 *
 * @experimental Settles with the Design panel's Block looks group.
 */
export function useLookTarget(
  look: SharedStyleRow | undefined,
  host: SharedStylesHost | undefined
): StyleTarget | undefined {
  const queued = useQueuedStyles(look, host);
  if (look === undefined || host === undefined || queued === undefined) {
    return undefined;
  }
  return {
    kind: "shared",
    worn: NONE,
    style: queued.style,
    readOnly: !host.mayChange
      ? NO_DESIGN_RIGHT
      : look.locked
        ? lockedStyleReason(look.name)
        : undefined,
    write: queued.write,
  };
}

/**
 * The target's styles as the edits queued since the last read leave them,
 * and the write that queues one.
 *
 * Every write still goes to the host as an address-level change, which the
 * host applies to what it has queued and judges unchanged or not there. The
 * controls show the edits on their way, so a value changed and changed back
 * before the first is read back is a change to the field (and so a write)
 * rather than a match with the stale read. A new read replaces them. A
 * refused edit stays shown, with its refusal beside the field, as a refused
 * block edit keeps the author's draft, until the next read. Design's text
 * styles are edited through it too.
 */
export function useQueuedStyles(
  read: SharedStyleRow | undefined,
  host: SharedStylesHost | undefined
):
  | {
      style: SharedStyleRow;
      write: (change: SharedStyleChange) => Promise<string | undefined>;
    }
  | undefined {
  const [queued, setQueued] = React.useState<{
    id: string;
    over: NodeStyles;
    styles: NodeStyles;
  } | null>(null);
  const write = React.useCallback(
    (change: SharedStyleChange): Promise<string | undefined> => {
      if (read === undefined || host === undefined) {
        return Promise.resolve("This shared style is no longer the target.");
      }
      setQueued(current => {
        const base =
          current !== null &&
          current.id === read.id &&
          current.over === read.styles
            ? current.styles
            : read.styles;
        const next = change(base);
        return next.kind === "write"
          ? { id: read.id, over: read.styles, styles: next.styles }
          : current;
      });
      return host.writeStyles(read.id, change);
    },
    [read, host]
  );
  if (read === undefined) return undefined;
  // Only while the read they were made over is still the read in hand.
  const showing =
    queued !== null && queued.id === read.id && queued.over === read.styles
      ? { ...read, styles: queued.styles }
      : read;
  return { style: showing, write };
}

/**
 * How widely a style reaches, in words, while it is the target: the blocks on
 * this page, then the documents the site's index counts. Read when the
 * target changes; "" until something is known.
 */
function useReachSentence(
  id: string | undefined,
  host: SharedStylesHost | undefined
): string {
  const usage = host?.usage;
  const [reach, setReach] = React.useState<{
    id: string;
    reach: SharedStyleReach;
  } | null>(null);
  React.useEffect(() => {
    if (id === undefined || usage === undefined) return;
    const controller = new AbortController();
    usage([id], controller.signal).then(
      answer => {
        const found = answer.styles.get(id);
        if (found !== undefined) setReach({ id, reach: found });
      },
      // A failed read leaves the reach unsaid rather than guessed: the page
      // count below still stands on its own.
      () => undefined
    );
    return () => controller.abort();
  }, [id, usage]);
  if (id === undefined) return "";
  const pageBlocks = host?.pageBlocks;
  const blocks =
    pageBlocks === undefined
      ? undefined
      : {
          count: pageBlocks.counts.get(id) ?? 0,
          complete: pageBlocks.complete,
        };
  return sharedStyleReachSentence(
    blocks,
    reach?.id === id ? reach.reach : undefined
  );
}

/** The bar's target, as it says it. */
function editTargetOf(target: StyleTarget, reach: string): EditTarget {
  if (target.kind === "block") return { kind: "block" };
  return {
    kind: "shared",
    id: target.style.id,
    name: target.style.name,
    className: target.style.className,
    reach,
  };
}

export interface StyleTargetBarProps {
  readonly editor: EditorState;
  readonly target: StyleTarget;
  readonly onChoose: (id: string | null) => void;
  /** Why the block's design is held, as {@link useStyleTarget} read it. */
  readonly held: string | undefined;
  readonly library: readonly NamedClass[] | undefined;
  /** The site's tokens, for drawing the look tiles as the canvas shows them. */
  readonly tokens?: SiteTokenSet;
  /** The mode the selected block is drawn in, which the tiles draw in. */
  readonly tokenMode: TokenMode;
  readonly libraryAbsence?: "pending" | "failed";
  readonly host: SharedStylesHost | undefined;
  /** The shared block verbs, for "Save as shared style…". */
  readonly verbs: CardVerbs | undefined;
  /** The device the canvas shows: "Desktop". */
  readonly device: string;
  /** The devices an edit reaches, in words: "All devices". */
  readonly deviceReach?: string;
  /** The device's glyph, as the top bar draws it. */
  readonly deviceIcon?: React.ComponentType<{ className?: string }>;
  /** The site's breakpoints, so Detach weighs a later style's narrower values. */
  readonly breakpoints?: BreakpointSet;
  readonly state: StyleState;
  readonly stateControl?: React.ReactNode;
  /** Go back to Normal, from the bar's state line. */
  readonly onBackToNormal?: (() => void) | undefined;
  /** Opens Design's Block styles at a block type, from under the tiles. */
  readonly onEditBlockStyles?: ((blockType: string) => void) | undefined;
}

/**
 * Apply the ops of a chip's page edit, or say why not: the plan's refusal
 * (the block's lock), or the page refusing the change (its limits). Said
 * through the shell, since the menu that asked has closed.
 */
function applyPlan(
  editor: EditorState,
  plan: { ok: true; ops: BuilderOp[] } | { ok: false; reason: string },
  refusedWords: string,
  report: (reason: string) => void
): void {
  if (!plan.ok) {
    report(plan.reason);
    return;
  }
  if (editor.applyAll(plan.ops) === null) report(refusedWords);
}

/**
 * Each chip's menu actions, page edits through the editor: take the style off
 * the block, or detach it (the block keeps the look the worn styles give it).
 * None without a selected block.
 */
function chipActions(
  editor: EditorState,
  nodeId: string | null,
  worn: readonly SharedStyleRow[],
  report: (reason: string) => void,
  breakpoints: BreakpointSet | undefined
): {
  onRemove?: (id: string) => void;
  onDetach?: (id: string) => void;
  detachHeld?: (id: string) => string | undefined;
} {
  if (nodeId === null) return {};
  return {
    onRemove: id =>
      applyPlan(
        editor,
        planRemoveSharedStyle(editor.document, nodeId, id, lockViewOf(editor)),
        `${nameOf(worn, id)} could not be taken off this block: the page could not take the change.`,
        report
      ),
    onDetach: id => {
      const plan = detachPlan(id);
      if (plan === undefined) return;
      applyPlan(
        editor,
        plan,
        `${nameOf(worn, id)} could not be detached from this block: the page could not take the change.`,
        report
      );
    },
    // The same plan, read before the click, so a refusal holds the item.
    detachHeld: id => {
      const plan = detachPlan(id);
      return plan === undefined || plan.ok ? undefined : plan.reason;
    },
  };
  function detachPlan(id: string) {
    const style = worn.find(row => row.id === id);
    if (style === undefined || nodeId === null) return undefined;
    return planDetachSharedStyle(
      editor.document,
      nodeId,
      style,
      worn,
      lockViewOf(editor),
      breakpoints
    );
  }
}

/** A worn style's name by its id, for words about it. */
function nameOf(worn: readonly SharedStyleRow[], id: string): string {
  return worn.find(row => row.id === id)?.name ?? "This shared style";
}

/**
 * The "what you're editing" bar, over the target this tab holds, then the
 * "Applied style: <name> · Change" row under it, which opens the block style
 * cards: the bar applies to everything below it, so it comes first.
 */
export function StyleTargetBar({
  editor,
  target,
  onChoose,
  held,
  library,
  libraryAbsence,
  host,
  verbs,
  breakpoints,
  tokens,
  tokenMode,
  onEditBlockStyles,
  // The device and the state, the canvas's own, handed to the bar whole.
  ...context
}: StyleTargetBarProps): React.JSX.Element {
  const nodeId = editor.selectedId;
  // The bar has no line of its own for a refusal, so it speaks through the
  // shell's notices, which outlive the menu that asked.
  const survive = useSurvivingReport();
  const report = (reason: string): void => survive(reason, () => false);
  const shared = target.kind === "shared" ? target : undefined;
  const reach = useReachSentence(shared?.style.id, host);
  const worn = target.worn;
  return (
    <>
      <EditingBar
        {...context}
        target={editTargetOf(target, reach)}
        chips={barChips(editor, nodeId, worn)}
        // Without a host there is nowhere to write a shared style's values.
        {...(host === undefined ? {} : { onTargetChange: onChoose })}
        {...chipActions(editor, nodeId, worn, report, breakpoints)}
        chipActionsHeld={held}
        // The shared styles too: choosing one would edit the held design.
        targetHeld={held}
        sharedReadOnly={shared?.readOnly}
        apply={applyOffer({
          editor,
          nodeId,
          worn,
          held,
          library,
          libraryAbsence,
        })}
        save={saveOffer(verbs)}
      />
      {/* Under the bar, which applies to everything below it: the block
          style the block wears, its cards one click away. */}
      <LookTiles
        editor={editor}
        library={library}
        held={held}
        tokens={tokens}
        mode={tokenMode}
        onRefused={report}
        onEditBlockStyles={onEditBlockStyles}
      />
    </>
  );
}

/**
 * The worn styles as the target menu lists them. A block style says what
 * choosing it does ("Edit Outline for every button that uses it"), since an
 * edit to it reaches every block of the type that wears it.
 */
function barChips(
  editor: EditorState,
  nodeId: string | null,
  worn: readonly SharedStyleRow[]
): EditingBarChip[] {
  const node =
    nodeId === null ? undefined : findNode(editor.document.nodes, nodeId);
  const label =
    node === undefined
      ? "block"
      : (getBlock(node.type)?.editor?.label ?? "block");
  // A text style is chosen and changed from the Text section's picker, so
  // it is no target here: its values are typography alone.
  return worn
    .filter(row => row.text !== true)
    .map(row => ({
      id: row.id,
      name: row.name,
      className: row.className,
      locked: row.locked,
      ...(row.look === true
        ? { hint: lookLineWords(row.name, label).everywhere }
        : {}),
    }));
}

/** Why "Save as shared style…" is held where the host offers no save. */
const NO_SAVE = "Shared styles can't be saved here.";

/**
 * "Save as shared style…": the block verb every menu runs, held with the
 * reason its rule gives, so the bar and the block's ⋯ menu agree.
 */
function saveOffer(verbs: CardVerbs | undefined): BarOffer {
  const save = verbs?.actions.find(
    action => action.id === "save-as-shared-style"
  );
  if (verbs === undefined || save === undefined) return { held: NO_SAVE };
  if (!save.enabled) return { held: save.reason ?? NO_SAVE };
  return { run: () => verbs.run("save-as-shared-style") };
}

/**
 * "Apply a shared style…": the site's styles to choose from, for a block that
 * wears no shared style and whose design isn't held. One per block in the
 * first release; a block style is worn beside one, so it holds nothing.
 */
function applyOffer({
  editor,
  nodeId,
  worn,
  held,
  library,
  libraryAbsence,
}: {
  editor: EditorState;
  nodeId: string | null;
  worn: readonly SharedStyleRow[];
  held: string | undefined;
  library: readonly NamedClass[] | undefined;
  libraryAbsence: "pending" | "failed" | undefined;
}): ApplyOffer {
  // A block style and a text style are worn beside a shared style.
  const wearing = worn.find(row => row.look !== true && row.text !== true);
  if (nodeId === null) return { held: "Select a block first." };
  if (held !== undefined) return { held };
  if (wearing !== undefined) {
    return { held: `This block already uses ${wearing.name}.` };
  }
  const nodeClassIds = findNode(editor.document.nodes, nodeId)?.classes ?? [];
  return {
    // Opened from the chip itself, once the menu has closed.
    picker: close => (
      <ClassSelector
        key={nodeId}
        nodeId={nodeId}
        library={library}
        libraryAbsence={libraryAbsence}
        nodeClassIds={nodeClassIds}
        autoFocus
        onNodeClassesChange={classIds => {
          // Asked of the live document at the moment of the write.
          if (
            designReadOnlyReason(
              editor.document,
              nodeId,
              lockViewOf(editor)
            ) !== undefined
          ) {
            return "refused";
          }
          const applied = editor.applyAll([
            { kind: "update", id: nodeId, patch: { classes: classIds } },
          ]);
          if (applied === null) return "refused";
          close();
          return "applied";
        }}
      />
    ),
  };
}
