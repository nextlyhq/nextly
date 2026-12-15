"use client";

/**
 * An entry's shared frame drawn on the canvas around the entry's own design:
 * the parts of the design the site wraps every entry of its collection in,
 * above and below the page being edited.
 *
 * The frame is not the entry's to edit: it is drawn from the PUBLISHED
 * frame the host hands over, quietened and inert, so nothing in it can be
 * pressed, focused, selected, typed into or dropped on, and a press on it
 * changes nothing on the canvas. It is marked as chrome, so the canvas's
 * selection, hit-testing and link guard leave it alone, and no block in it
 * carries an address, so no drop can land in it. Only its own bar is live: it
 * names the frame and, for someone who may change it, offers the way to edit
 * it, which the host decides and opens.
 *
 * Drawn by the same surround as a page's header and footer
 * (`canvas-layout-parts`), between them and the page, each part with its own
 * scope for its styles. The host hands the frame around the canvas
 * ({@link EntryFrameContext}) rather than as one of its props: it is the
 * page's surroundings on the site, read where the page's parts are laid
 * out, and a canvas with no frame around it is drawn exactly as before.
 *
 * @experimental Settles when collection templates ship.
 * @module canvas-entry-frame
 */
import type { BlockDocument, DefinitionsById } from "@nextlyhq/blocks-engine";
import type { PageRendererProps, PartSheet } from "@nextlyhq/blocks-react";
import { ExternalLink } from "lucide-react";
import { createContext, useContext, type Context, type JSX } from "react";

import { CHROME_ATTRIBUTE } from "./canvas-chrome";
import { CANVAS_REGION_CLASS, RegionContent } from "./canvas-regions";

/**
 * An entry's frame as the host hands it to the canvas: what is drawn above
 * and below the page, and the words and way out its bar shows.
 *
 * @experimental Settles when collection templates ship.
 */
export interface CanvasEntryFrame {
  /** The frame's blocks drawn above the page; absent for none. */
  readonly before?: BlockDocument;
  /** The frame's blocks drawn below the page; absent for none. */
  readonly after?: BlockDocument;
  /** The PUBLISHED definitions the frame's component placements are drawn from. */
  readonly definitions?: DefinitionsById;
  /** What its bar shows: "Shared frame · Case study". */
  readonly tag: string;
  /** What it is announced as, saying it is not edited here. */
  readonly label: string;
  /**
   * Said on the bar where the site does not draw the page inside the frame:
   * the frame has no place for it.
   */
  readonly note?: string;
  /** The way to edit the frame, for someone who may; absent for anyone else. */
  readonly edit?: {
    /** The button's words: "Edit frame". */
    readonly text: string;
    /** Its hint, saying where it opens: "Opens the frame in a new tab". */
    readonly hint: string;
    readonly onEdit: () => void;
  };
}

/**
 * The frame the canvas inside draws around its page, or undefined for none.
 * Provided by the host around the canvas.
 *
 * @experimental Settles when collection templates ship.
 */
export const EntryFrameContext: Context<CanvasEntryFrame | undefined> =
  createContext<CanvasEntryFrame | undefined>(undefined);

/** The frame the host hands the canvas, or undefined for none. */
export function useEntryFrameAround(): CanvasEntryFrame | undefined {
  return useContext(EntryFrameContext);
}

/** Which side of the page a part of the frame is drawn on. */
export type EntryFrameSide = "before" | "after";

/** The attribute naming a drawn frame part's side. */
export const ENTRY_FRAME_ATTRIBUTE = "data-nx-entry-frame";

/** The class on a frame part's bar, which the frame hands the admin's face. */
const ENTRY_FRAME_BAR_CLASS = "nx-canvas-entry-frame__bar";

/**
 * One part of the frame on the canvas: its blocks quietened and inert, and
 * its bar. The bar sits on the edge away from the page (the top part's at its
 * top, the bottom part's at its bottom), so it never covers the design.
 */
export function EntryFramePart({
  frame,
  side,
  document,
  rendered,
  sheet,
  dimmed,
}: {
  frame: CanvasEntryFrame;
  side: EntryFrameSide;
  document: BlockDocument;
  /** The canvas's own renderer inputs, less what belongs to the page alone. */
  rendered: Omit<PageRendererProps, "document" | "siteStyles"> | undefined;
  /** How this part treats the site sheet, and the scope it compiles under. */
  sheet: PartSheet;
  /** Whether a header or footer is edited in place: then this is out of reach. */
  dimmed: boolean;
}): JSX.Element {
  const bar = <EntryFrameBar frame={frame} />;
  return (
    <div
      className={`${CANVAS_REGION_CLASS} nx-canvas-entry-frame`}
      {...{ [CHROME_ATTRIBUTE]: "", [ENTRY_FRAME_ATTRIBUTE]: side }}
      // Its own words decide its direction, never the page's.
      dir="auto"
      role="group"
      aria-label={frame.label}
      inert={dimmed}
      aria-hidden={dimmed ? "true" : undefined}
    >
      {side === "before" ? bar : null}
      {/* A picture of the frame, not its words: hidden from a screen reader,
          which hears the group's name instead. */}
      <div className="nx-canvas-region__content" inert aria-hidden="true">
        <RegionContent
          document={document}
          definitions={frame.definitions}
          rendered={rendered}
          sheet={sheet}
        />
      </div>
      {side === "after" ? bar : null}
    </div>
  );
}

/** The frame's name, its note, and the way to edit it where there is one. */
function EntryFrameBar({ frame }: { frame: CanvasEntryFrame }): JSX.Element {
  const { edit } = frame;
  return (
    <div className={ENTRY_FRAME_BAR_CLASS}>
      <span className="nx-canvas-entry-frame__tag">{frame.tag}</span>
      {frame.note === undefined ? null : (
        <span className="nx-canvas-entry-frame__note">{frame.note}</span>
      )}
      {edit === undefined ? null : (
        <button
          type="button"
          className="nx-canvas-entry-frame__edit"
          title={edit.hint}
          // The hint is part of its name, so a screen reader hears where it
          // opens before pressing it.
          aria-label={`${edit.text}. ${edit.hint}`}
          onClick={event => {
            event.stopPropagation();
            edit.onEdit();
          }}
        >
          {edit.text}
          <ExternalLink aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
