"use client";

/**
 * A Menu with no links, on the canvas: "No links yet · Add link" over the
 * empty box the block draws where an author is looking. "Add link" selects
 * the Menu and opens the site's link picker from its Content › Links, the
 * one place links are added, so the canvas never holds a second picker.
 * A Menu whose links are all left out of the page (each to a page that is
 * gone or not published) says so instead, "Its links are hidden on the site
 * · Edit links", which opens its Content › Links, where each row says why.
 *
 * Drawn in the first-add layer, like the chooser, at each box's measured
 * rectangle and kept current by `watchCanvasFor`; the Menu asking its first
 * question is left to the question. Nothing is written to the document: the
 * published page still draws nothing for an empty Menu.
 *
 * @module canvas/menu-empty-states
 */
import { findNode, type BlockDocument } from "@nextlyhq/blocks-engine";
import {
  INSTANCE_ATTRIBUTE,
  MENU_EMPTY_ATTRIBUTE,
  NODE_ID_ATTRIBUTE,
} from "@nextlyhq/blocks-react";
import { Button } from "@nextlyhq/ui";
import { Plus } from "lucide-react";
import * as React from "react";

import type { EditorState } from "../store/editor-state";
import type { Rect } from "../geometry";
import { ADD_LINK_ITEM } from "../inspector/content/menu-links-control";
import { CANVAS_ROOT_CLASS } from "../shell-state";

import { sameRect, shownRectOf } from "./block-shown-rect";
import { useCanvasFrame } from "./canvas-frame-context";
import { watchCanvasFor } from "./canvas-geometry-watch";
import { overlaySpaceOf } from "./geometry-dom";

/** The words the empty state says. */
export const MENU_EMPTY_WORDS = {
  empty: "No links yet",
  addLink: "Add link",
  hidden: "Its links are hidden on the site",
  editLinks: "Edit links",
} as const;

/** One empty Menu on the canvas, where it is drawn; `null` until laid out. */
interface EmptyMenu {
  readonly nodeId: string;
  /** Why: no links at all, or every link left out of the page. */
  readonly why: "none" | "hidden";
  readonly rect: Rect | null;
}

/**
 * Every empty Menu of this page the canvas draws, measured in the layer's
 * space. One a placed component draws is left out, as an empty Embed is:
 * its node is the component's, not the page's, so nothing here could select
 * or fill it, and a press on it selects the placement as before.
 */
function emptyMenusIn(
  layer: HTMLElement,
  document: BlockDocument
): EmptyMenu[] {
  const root = overlaySpaceOf(layer, CANVAS_ROOT_CLASS)?.root;
  if (root === undefined) return [];
  return [
    ...root.querySelectorAll<HTMLElement>(
      `[${MENU_EMPTY_ATTRIBUTE}][${NODE_ID_ATTRIBUTE}]`
    ),
  ].flatMap(box => {
    if (box.hasAttribute(INSTANCE_ATTRIBUTE)) return [];
    const nodeId = box.getAttribute(NODE_ID_ATTRIBUTE) ?? "";
    if (findNode(document.nodes, nodeId)?.type !== "core/menu") return [];
    const why =
      box.getAttribute(MENU_EMPTY_ATTRIBUTE) === "hidden" ? "hidden" : "none";
    return [{ nodeId, why, rect: shownRectOf(layer, nodeId)?.rect ?? null }];
  });
}

/** Two lists of empty Menus at the same places. */
function sameMenus(a: readonly EmptyMenu[], b: readonly EmptyMenu[]): boolean {
  return (
    a.length === b.length &&
    a.every((menu, at) => {
      const other = b[at];
      return (
        other !== undefined &&
        other.nodeId === menu.nodeId &&
        other.why === menu.why &&
        sameRect(other.rect, menu.rect)
      );
    })
  );
}

export interface MenuEmptyStatesProps {
  readonly editor: Pick<EditorState, "document" | "select" | "askSetting">;
  /** A block is being dragged: nothing is drawn, so the drag reaches the canvas. */
  readonly hidden?: boolean;
  /** The Menu asking its first question, which draws its own plate. */
  readonly asking?: string | undefined;
}

/** "No links yet · Add link" over each empty Menu on the canvas. */
export function MenuEmptyStates({
  editor,
  hidden = false,
  asking,
}: MenuEmptyStatesProps): React.JSX.Element {
  const layer = React.useRef<HTMLDivElement | null>(null);
  const [menus, setMenus] = React.useState<readonly EmptyMenu[]>([]);
  // Read by the measure, which outlives the render that made it.
  const latestDocument = React.useRef(editor.document);
  latestDocument.current = editor.document;
  const measure = React.useCallback(() => {
    const element = layer.current;
    const next =
      element === null ? [] : emptyMenusIn(element, latestDocument.current);
    setMenus(current => (sameMenus(current, next) ? current : next));
  }, []);
  // Measured again when the canvas's frame or zoom changes, as the
  // first-add chooser is: the plates are placed in the host's pixels.
  const canvasFrame = useCanvasFrame();
  React.useLayoutEffect(() => {
    measure();
  }, [measure, editor.document, canvasFrame]);
  React.useEffect(
    () => watchCanvasFor(() => layer.current, measure),
    [measure, canvasFrame]
  );

  const { select, askSetting } = editor;
  const act = (menu: EmptyMenu): void => {
    if (askSetting === undefined) {
      select(menu.nodeId);
      return;
    }
    // Selects the Menu, and opens "Add link" in its Content › Links, or for
    // one whose links are hidden, its Links, where each row says why.
    askSetting(menu.nodeId, {
      tab: "content",
      id: "links",
      ...(menu.why === "none" ? { item: ADD_LINK_ITEM } : {}),
    });
  };

  return (
    <div ref={layer} className="nx-menu-empty">
      {hidden
        ? null
        : menus
            .filter(menu => menu.nodeId !== asking)
            .map(menu => (
              <div
                key={menu.nodeId}
                className="nx-menu-empty__plate"
                data-menu-empty={menu.nodeId}
                // Off screen until measured, so nothing is reached that the
                // author cannot see.
                style={
                  menu.rect === null
                    ? { visibility: "hidden", left: 0, top: 0 }
                    : {
                        left: menu.rect.x,
                        top: menu.rect.y,
                        width: menu.rect.width,
                        minHeight: menu.rect.height,
                      }
                }
                // A press on the plate's own text selects the Menu, as a
                // press on the block does; its button stays its own.
                onClick={event => {
                  event.stopPropagation();
                  select(menu.nodeId);
                }}
                onPointerDown={event => event.stopPropagation()}
              >
                <span className="nx-menu-empty__words">
                  {menu.why === "none"
                    ? MENU_EMPTY_WORDS.empty
                    : MENU_EMPTY_WORDS.hidden}
                </span>
                <span className="nx-menu-empty__dot" aria-hidden="true">
                  ·
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="nx-menu-empty__add"
                  onClick={event => {
                    event.stopPropagation();
                    act(menu);
                  }}
                >
                  {menu.why === "none" ? (
                    <>
                      <Plus aria-hidden="true" />
                      {MENU_EMPTY_WORDS.addLink}
                    </>
                  ) : (
                    MENU_EMPTY_WORDS.editLinks
                  )}
                </Button>
              </div>
            ))}
    </div>
  );
}
