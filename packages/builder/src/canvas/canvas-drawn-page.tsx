"use client";

/**
 * The page as the canvas draws it: the definitions it reaches with their
 * conditions lifted, what the renderer is given while conditions are or are
 * not applied, the document and window blocks are drawn in, and the page
 * rendered with the regions of its Layout.
 *
 * @module canvas-drawn-page
 */

import {
  allBlocks,
  type AnyBlockDefinition,
  type BlockDocument,
  type BlockNode,
} from "@nextlyhq/blocks-engine";
import {
  PageRenderer,
  registeredBlocks,
  type BlockResolver,
  type PageRendererProps,
} from "@nextlyhq/blocks-react";
import {
  BlockEnvironmentProvider,
  type BlockEnvironment,
} from "@nextlyhq/blocks-react/environment";
import {
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import {
  revealedDefinitions,
  revealedForCanvas,
  type AppliedConditions,
} from "../conditions/applied-conditions";
import { withConditionHiddenBlock } from "../conditions/condition-hidden-block";

import { useLayoutParts, type LayoutParts } from "./canvas-layout-parts";
import type { CanvasEditingRegion } from "./canvas-props";
import type { CanvasRegion } from "./canvas-regions";
import { PagePlaceholder } from "./page-placeholder";
import { addressedDocuments, textPlaceholderRules } from "./text-placeholders";

// Moved beside `revealedForCanvas`, so a reader with no React (the page
// checks) composes the page from the same definitions; kept importable here.
export { revealedDefinitions } from "../conditions/applied-conditions";

/**
 * The document and window the canvas draws in, held where nothing walking an
 * object's own keys can reach them.
 *
 * The value is a prop of the environment provider, and React's development
 * build describes every changed prop for its performance panel by walking the
 * object's own enumerable keys a few levels down. A plain `{ document, window }`
 * leads that walk into the window, whose own keys include each child frame —
 * and a page with an Embed block has one in an opaque origin, where reading
 * anything throws a `SecurityError`. It threw while React was running the
 * commit's effects, so the effects after it never ran: the canvas stopped
 * measuring its region, and the device and zoom controls stopped moving it.
 *
 * Private fields behind getters are not own enumerable keys, so the walk finds
 * nothing to enter, while `environment.window` reads exactly as before.
 */
class CanvasEnvironment implements BlockEnvironment {
  readonly #document: Document;
  readonly #window: Window;

  constructor(document: Document, view: Window) {
    this.#document = document;
    this.#window = view;
  }

  get document(): Document {
    return this.#document;
  }

  get window(): Window {
    return this.#window;
  }
}

/**
 * The document and window the blocks are drawn in, for block code that
 * measures itself or listens (`useBlockEnvironment`). Read from the canvas
 * root's OWN document rather than the globals, so the answer is the frame's
 * once the canvas renders inside one, with nothing here to change.
 * `undefined` until the root has mounted, which the hook passes on rather
 * than falling back to the admin page. Built as a `CanvasEnvironment` rather
 * than an object literal; see there for why.
 */
export function useCanvasEnvironment(
  root: React.RefObject<HTMLDivElement | null>
): BlockEnvironment | undefined {
  const [environment, setEnvironment] = useState<BlockEnvironment | undefined>(
    undefined
  );
  useEffect(() => {
    const view = root.current?.ownerDocument.defaultView;
    if (root.current === null || view == null) return;
    setEnvironment(new CanvasEnvironment(root.current.ownerDocument, view));
  }, [root]);
  return environment;
}

/**
 * What the canvas renders the page with. Conditions not applied, a placed
 * component's definitions with their conditions lifted, so each conditioned
 * block is drawn. Applied, the definitions as stored, their blocks judged
 * for the previewed entry by the renderer as the page's route judges them
 * (`entryJudged`), and the blocks with the hidden-block marker among them.
 */
function drawnRenderOf(
  rendered: Omit<PageRendererProps, "document" | "siteStyles"> | undefined,
  document: BlockDocument,
  applied: AppliedConditions | undefined
): Omit<PageRendererProps, "document" | "siteStyles"> | undefined {
  if (applied === undefined) {
    return rendered?.definitions === undefined
      ? rendered
      : {
          ...rendered,
          definitions: revealedDefinitions(
            document,
            rendered.definitions,
            rendered.limits
          ),
        };
  }
  return {
    ...rendered,
    entryJudged: applied.entryJudgement,
    blocks: withConditionHiddenBlock(rendered?.blocks ?? registeredBlocks()),
  };
}

/**
 * Whether a block's output arrives after a promise: its render is an `async`
 * function, as a Button's (its link and icon resolved) and an Image's are.
 * Asked by the function's constructor, which every `async` function shares.
 */
function drawsLater(definition: AnyBlockDefinition | undefined): boolean {
  return definition?.render.constructor.name === "AsyncFunction";
}

/**
 * How one page's blocks differ from another's: `"blocks"` where a block was
 * added, removed or moved; `"waits"` where only what blocks hold changed and
 * a block whose output arrives after a promise is among those changed;
 * `"held"` where only what other blocks hold changed, or nothing did.
 */
type Difference = "blocks" | "waits" | "held";

/** The larger of two differences: `blocks` over `waits` over `held`. */
function larger(one: Difference, other: Difference): Difference {
  if (one === "blocks" || other === "blocks") return "blocks";
  return one === "waits" || other === "waits" ? "waits" : "held";
}

/**
 * How two lists of blocks differ. A block left as it was keeps its object in
 * the next document, so only the branches an edit changed are walked.
 */
function differenceOf(
  before: readonly BlockNode[] | undefined,
  after: readonly BlockNode[] | undefined,
  blocks: BlockResolver
): Difference {
  if (before === after) return "held";
  if (before === undefined || after === undefined) return "blocks";
  if (before.length !== after.length) return "blocks";
  let found: Difference = "held";
  for (const [index, node] of before.entries()) {
    found = larger(found, nodeDifference(node, after[index], blocks));
    if (found === "blocks") return found;
  }
  return found;
}

/** How one block differs from the block in its place in the next document. */
function nodeDifference(
  node: BlockNode,
  other: BlockNode | undefined,
  blocks: BlockResolver
): Difference {
  if (other === node) return "held";
  if (other === undefined || other.id !== node.id) return "blocks";
  if (other.type !== node.type) return "blocks";
  const own = drawsLater(blocks.get(other.type)) ? "waits" : "held";
  return larger(own, slotsDifference(node.slots, other.slots, blocks));
}

/** How a block's slots differ, slot by slot. */
function slotsDifference(
  before: BlockNode["slots"],
  after: BlockNode["slots"],
  blocks: BlockResolver
): Difference {
  const names = new Set([
    ...Object.keys(before ?? {}),
    ...Object.keys(after ?? {}),
  ]);
  let found: Difference = "held";
  for (const name of names) {
    found = larger(found, differenceOf(before?.[name], after?.[name], blocks));
    if (found === "blocks") return found;
  }
  return found;
}

/**
 * The document the page is drawn from.
 *
 * A block whose output arrives after a promise (a Button resolving its link
 * or icon, an Image, a container) runs again when what it holds changes, and
 * the renderer's boundary around it would hide what it drew
 * (`display: none`) until the new output arrived: the block left the canvas
 * for a few frames on every change of its settings. So an edit that changes
 * such a block, and keeps the page's blocks where they are, is drawn as a
 * deferred value: React draws the page again with it in the background, and
 * keeps what it drew on screen until that render is ready rather than hiding
 * it, which is React's own way of showing the old content while new content
 * loads (`useDeferredValue`).
 *
 * Every other edit is drawn at once, with no second render behind it: a
 * background render starts again on each newer value, so a drag on a slow
 * machine would be drawn only once the pointer rested; and the canvas
 * selects, marks and scrolls to a block added or moved by its element
 * straight after the edit, so the element has to be there.
 */
function useDrawnDocument(
  document: BlockDocument,
  blocks: BlockResolver
): BlockDocument {
  // The document the canvas last drew, noted once a draw is committed.
  const drawn = useRef(document);
  const waits =
    drawn.current !== document &&
    differenceOf(drawn.current.nodes, document.nodes, blocks) === "waits";
  // Deferred only while an edit waits, so any other edit costs no second
  // render: the value given stays `undefined` and React has nothing to defer.
  const late = useDeferredValue(waits ? document : undefined);
  const shown = !waits || late === document ? document : drawn.current;
  useLayoutEffect(() => {
    drawn.current = shown;
  });
  return shown;
}

/**
 * The page, drawn, and the regions of its Layout around it.
 *
 * The parts in drawing order, each with how it treats the site sheet:
 * `undefined` when there are no regions, so a canvas without a Layout renders
 * exactly as it did.
 */
export function useDrawnPage({
  regions,
  rendered,
  sheet,
  document: edited,
  environment,
  applied,
  addressed,
  placeholder,
  region,
}: {
  regions: readonly CanvasRegion[] | undefined;
  rendered: Omit<PageRendererProps, "document" | "siteStyles"> | undefined;
  sheet: NonNullable<PageRendererProps["siteStyles"]>;
  document: BlockDocument;
  environment: BlockEnvironment | undefined;
  applied: AppliedConditions | undefined;
  /**
   * Whether the page's blocks carry their addresses: false while a region of
   * its layout is edited in place, so no surface can find, mark or select a
   * block of the page then, nor take one for the region's block of the same
   * id.
   */
  addressed: boolean;
  /**
   * Words for a grey box drawn after the page, where any page goes, for a
   * document view with no page of its own; absent, none is drawn.
   */
  placeholder?: string | undefined;
  /**
   * The header or footer edited in place, drawn with the editor's addresses
   * from its own document; absent while the page is edited.
   */
  region?: CanvasEditingRegion | undefined;
}): { drawn: LayoutParts | undefined; page: React.JSX.Element } {
  const drawn = useLayoutParts(regions, rendered, sheet);
  // Kept on screen while a block's new output is on its way; see there.
  const document = useDrawnDocument(
    edited,
    rendered?.blocks ?? registeredBlocks()
  );
  // Every conditioned block drawn, whoever the page would show it to, so the
  // author can see and select it; the marks say it isn't shown to everyone.
  // While conditions are applied, `document` is already the page as they
  // leave it (a hidden block as its marker), with the previewed entry's
  // blocks composed in, which are revealed as they are without conditions.
  // A block a list's entry decides keeps its conditions while the entries
  // are judged, for the renderer to judge against each one drawn.
  const limits = rendered?.limits;
  const drawable = useMemo(
    () => revealedForCanvas(document, applied, limits),
    [document, applied, limits]
  );
  // A placed component's definition too: its conditioned blocks are drawn,
  // as the page's are. While conditions are applied, the renderer also knows
  // the marker a hidden block is drawn as.
  const drawnRender = useMemo(
    () => drawnRenderOf(rendered, document, applied),
    [rendered, document, applied]
  );
  // The gray words empty text shows while it is edited, never stored and
  // never on a published page (see `text-placeholders`).
  const placeholders = useMemo(
    () =>
      textPlaceholderRules(
        allBlocks(),
        // The page, or a header or footer while it is edited in place: it is
        // drawn from its own document, and the page under it then carries
        // no addresses.
        addressedDocuments(
          { document: drawable, components: drawnRender?.definitions },
          region === undefined
            ? undefined
            : { document: region.document, components: region.definitions }
        ),
        drawnRender?.blocks ?? registeredBlocks()
      ),
    [drawable, drawnRender, region]
  );
  const page = useMemo(
    () => (
      <BlockEnvironmentProvider value={environment}>
        <PageRenderer
          {...drawnRender}
          document={drawable}
          siteStyles={sheet}
          {...drawn?.page}
          // What makes the hit-testing above possible at all. The renderer emits
          // the node attribute only when asked, because a PUBLISHED page should
          // not carry an editor's addressing — so the canvas asks and a route
          // does not. Spread first and set here deliberately: a caller passing
          // `nodeAttribute: false` through `render` would silently disable
          // selection for the whole canvas. Withheld only while a region is
          // edited in place, when the page is not the document being edited.
          nodeAttribute={addressed}
          // What its images and lists drew is kept as it is while it is not
          // addressed, as it is while it is: the node attribute alone would
          // otherwise run them again on every edit in the region.
          {...(addressed ? {} : { keepAsyncOutputs: true })}
        />
        {placeholder === undefined ? null : (
          <PagePlaceholder words={placeholder} />
        )}
        {placeholders === "" ? null : <style>{placeholders}</style>}
      </BlockEnvironmentProvider>
    ),
    [
      drawnRender,
      drawable,
      sheet,
      environment,
      drawn,
      addressed,
      placeholder,
      placeholders,
    ]
  );
  return { drawn, page };
}
