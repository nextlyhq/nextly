/**
 * What a style's sample draws, and what it draws it with: one block of the
 * style's block type per state, compiled from the canvas's own render
 * inputs with the style's WORKING values in place of its stored ones.
 *
 * The working values replace the style in the site's library the sample
 * compiles, so the sample's sheet is the one the canvas would compile once
 * the edit is stored: a value just set shows at once, and one just reset is
 * gone at once, the block's own look included (its values are laid over
 * the type's defaults, which the sample compiles for its own block, on a
 * page with no block of the type as on one with several).
 *
 * @module specimen/sample-document
 */

import {
  getBlock,
  type BlockDocument,
  type BlockNode,
  type NamedClass,
  type NodeStyles,
  type StyleState,
} from "@nextlyhq/blocks-engine";

import type { CanvasProps } from "../canvas/canvas-props";

/** The id of the block drawn for one state. */
export function sampleNodeId(state: StyleState): string {
  return `nx-builder-sample-${state}`;
}

/**
 * The props a sample block starts with: the type's own example, the one its
 * definition gives for previews, over the props a new block starts with.
 */
function sampleProps(blockType: string): Record<string, unknown> {
  const definition = getBlock(blockType);
  return {
    ...(definition?.defaultProps as Record<string, unknown> | undefined),
    ...(definition?.example.props as Record<string, unknown> | undefined),
  };
}

/**
 * A stand-in block of a type, drawn where no block of the page is behind a
 * preview: the type at its current version, so its props are read as the
 * type now writes them, started from the type's own example.
 *
 * @experimental Settles with the style editors' samples.
 */
export function standInBlock(blockType: string, id: string): BlockNode {
  return {
    id,
    type: blockType,
    version: getBlock(blockType)?.version ?? 1,
    props: sampleProps(blockType),
  };
}

/** How many levels of starting blocks a sample fills. */
const MAX_SAMPLE_DEPTH = 3;

/** What a container a sample draws holds when its type says nothing. */
const SAMPLE_CONTENT = ["core/heading", "core/text"] as const;

/**
 * What a sample block holds, so a container's style has an area to paint
 * and its text shows: the children its type's example gives; else the
 * blocks its type starts a new one with; else, where it takes any block, a
 * heading and text. Nothing for a block with no children, or one that takes
 * only certain blocks and names none to start with. A block it starts with
 * is filled the same way (a Columns' Column holds a heading and text), a
 * few levels down at most, so a type that starts with itself still ends.
 */
function sampleSlots(
  blockType: string,
  id: string,
  depth = 0
): Record<string, BlockNode[]> | undefined {
  if (depth >= MAX_SAMPLE_DEPTH) return undefined;
  const definition = getBlock(blockType);
  const example = definition?.example.slots;
  if (example !== undefined) return structuredClone(example);
  const children = definition?.slots?.children;
  if (children === undefined) return undefined;
  const starts =
    children.defaultBlock?.map(each => ({
      type: each.type,
      props: each.props,
    })) ??
    (children.allow === undefined
      ? SAMPLE_CONTENT.map(type => ({ type, props: undefined }))
      : []);
  if (starts.length === 0) return undefined;
  return {
    children: starts.map((start, at) => {
      const childId = `${id}-${at}`;
      const block = standInBlock(start.type, childId);
      const slots = sampleSlots(start.type, childId, depth + 1);
      return {
        ...block,
        ...(start.props === undefined
          ? {}
          : { props: { ...block.props, ...start.props } }),
        ...(slots === undefined ? {} : { slots }),
      };
    }),
  };
}

/** The style a sample shows: by id, with the values being edited. */
export interface SampleEdit {
  /** The style's id in the site's library. */
  readonly id: string;
  /** The block type it is a style of. */
  readonly blockType: string;
  /** Whether it is the type's own look, which no block wears by name. */
  readonly own: boolean;
  /** Its values, the edits not stored yet included. */
  readonly styles: NodeStyles;
  /**
   * A block style's icon as the editor holds it, drawn by the sample's
   * blocks as a page draws the style's icon. Absent: the style's stored one.
   */
  readonly icon?: string;
  /** Where that icon sits; after the text when absent. */
  readonly iconPlace?: "before" | "after";
}

/**
 * One block of the type per state, in the order given, each wearing the
 * style and holding what it holds (`sampleSlots`); a block of an own look
 * wears no style, which is how a block shows its type's own look.
 */
export function sampleDocument(
  edit: Pick<SampleEdit, "id" | "blockType" | "own">,
  states: readonly StyleState[]
): BlockDocument {
  return {
    formatVersion: 1,
    kind: "page",
    nodes: states.map(state => {
      const id = sampleNodeId(state);
      const slots = sampleSlots(edit.blockType, id);
      return {
        ...standInBlock(edit.blockType, id),
        ...(edit.own ? {} : { classes: [edit.id] }),
        ...(slots === undefined ? {} : { slots }),
      };
    }),
  };
}

/**
 * The site's library with the style's working values in place of its stored
 * ones. For an own look, the type's ★ mark is left off its other looks too,
 * since a block wearing no look wears the ★ one: the sample block then
 * shows the own look it was drawn for.
 */
function withWorking(
  library: readonly NamedClass[] | undefined,
  edit: SampleEdit
): NamedClass[] | undefined {
  return library?.map(entry => {
    if (entry.id === edit.id) return withWorkingValues(entry, edit);
    if (!edit.own || entry.blockType !== edit.blockType || !entry.starred) {
      return entry;
    }
    const unstarred: NamedClass = { ...entry };
    delete unstarred.starred;
    return unstarred;
  });
}

/** The style with the editor's values, and its icon where the editor holds one. */
function withWorkingValues(entry: NamedClass, edit: SampleEdit): NamedClass {
  if (edit.icon === undefined) return { ...entry, styles: edit.styles };
  const { iconPlace: _place, ...rest } = entry;
  return {
    ...rest,
    styles: edit.styles,
    icon: edit.icon,
    ...(edit.iconPlace === undefined ? {} : { iconPlace: edit.iconPlace }),
  };
}

/** The canvas's render inputs, as a style editor's sample is handed them. */
export type SampleRender = Pick<CanvasProps, "siteStyles" | "render">;

/**
 * The canvas's render inputs with the style's working values, every other
 * input as the canvas has it: the site's sheet, its style context (block
 * defaults, Site text, breakpoints, forceable states), the host's policy.
 */
export function sampleInputs(
  inputs: SampleRender,
  edit: SampleEdit
): SampleRender {
  const { siteStyles, render } = inputs;
  const styleContext = render?.styleContext;
  return {
    siteStyles:
      siteStyles === false
        ? false
        : {
            ...siteStyles,
            ...(siteStyles.classes === undefined
              ? {}
              : { classes: withWorking(siteStyles.classes, edit) }),
          },
    ...(render === undefined
      ? {}
      : {
          render: {
            ...render,
            ...(styleContext?.namedClasses === undefined
              ? {}
              : {
                  styleContext: {
                    ...styleContext,
                    namedClasses: withWorking(styleContext.namedClasses, edit),
                  },
                }),
          },
        }),
  };
}
