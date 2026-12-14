"use client";

/**
 * A Menu edited on the canvas:
 *
 * - a click on one of its links selects the Menu and opens that link's row in
 *   its Content › Links, by the same ask a page check's item makes, with
 *   focus left on the canvas; the second click of a double-click asks
 *   nothing again, since a double-click edits the label in place
 *   (`use-inline-text`);
 * - the row open in the panel shows its dropdown open, a sub-link's row the
 *   dropdown it sits in: as a popover where the Menu draws its dropdowns as
 *   popovers, as an open fold where it draws them as folds (in the phone
 *   menu, and in a browser with no popover);
 * - "Preview: Open" in the panel shows the phone menu open, and the canvas's
 *   own Close (or Escape, or a click outside it) reads back as Closed.
 *
 * What the panel shows open reaches the canvas through the editor's shared
 * holders (`hovered-block`), and only the Menu the panel shows (the one
 * selected) is opened. Nothing is written to the document: the page a
 * visitor gets starts closed.
 *
 * @module canvas/menu-canvas-editing
 */
import { findNode } from "@nextlyhq/blocks-engine";
import {
  INSTANCE_ATTRIBUTE,
  menuLinkOfLabelProp,
  NODE_ID_ATTRIBUTE,
  PROP_ATTRIBUTE,
} from "@nextlyhq/blocks-react";
import * as React from "react";

import { CANVAS_ROOT_CLASS } from "../shell-state";
import type { EditorState } from "../store/editor-state";

import { useCanvasFrame } from "./canvas-frame-context";
import { watchCanvasFor } from "./canvas-geometry-watch";
import { isElement, isHTMLElement } from "./dom-kind";
import { overlaySpaceOf } from "./geometry-dom";
import { useHeld, useMenuShownHolders } from "./hovered-block";

/** The Menu's block type. */
const MENU_BLOCK = "core/menu";

/** The markers the Menu's own markup carries, which this finds its parts by. */
const SUB = "data-nx-menu-sub";
const DROPDOWN = "data-nx-menu-dropdown";
const FOLD = "data-nx-menu-fold";
const PANEL = "data-nx-menu-panel";

/** The page's Menu an element is drawn by, by its node, or `null`. */
function menuNodeOf(
  element: Element,
  document: EditorState["document"]
): string | null {
  const owner = element.closest(`[${NODE_ID_ATTRIBUTE}]`);
  // A Menu a placed component draws is the component's, not the page's.
  if (owner === null || owner.hasAttribute(INSTANCE_ATTRIBUTE)) return null;
  const id = owner.getAttribute(NODE_ID_ATTRIBUTE) ?? "";
  return findNode(document.nodes, id)?.type === MENU_BLOCK ? id : null;
}

/** The link a click landed on, and its Menu, or `null`. */
function clickedLink(
  target: EventTarget | null,
  document: EditorState["document"]
): { readonly menu: string; readonly link: string } | null {
  if (!isElement(target)) return null;
  const marked = target.closest(`[${PROP_ATTRIBUTE}]`);
  const link = menuLinkOfLabelProp(marked?.getAttribute(PROP_ATTRIBUTE) ?? "");
  if (marked === null || link === undefined) return null;
  const menu = menuNodeOf(marked, document);
  return menu === null ? null : { menu, link };
}

/** The selected Menu's landmark on the canvas, by its node. */
function menuElement(root: Element, id: string): HTMLElement | null {
  // Compared rather than put in a selector: a node's id is stored data.
  return (
    [...root.querySelectorAll<HTMLElement>(`[${NODE_ID_ATTRIBUTE}]`)].find(
      each =>
        each.getAttribute(NODE_ID_ATTRIBUTE) === id &&
        !each.hasAttribute(INSTANCE_ATTRIBUTE)
    ) ?? null
  );
}

/** The item holding a dropdown that a link is, or sits in, on the canvas. */
function dropdownItemOf(menu: Element, link: string): Element | null {
  const label = [...menu.querySelectorAll(`[${PROP_ATTRIBUTE}]`)].find(
    each =>
      menuLinkOfLabelProp(each.getAttribute(PROP_ATTRIBUTE) ?? "") === link
  );
  return label?.closest(`[${SUB}]`) ?? null;
}

/** The selected Menu's phone panel on the canvas, where it draws one. */
function panelOf(root: Element | null, menu: string): HTMLElement | null {
  const element = root === null ? null : menuElement(root, menu);
  return element?.querySelector<HTMLElement>(`[${PANEL}]`) ?? null;
}

/** A child of `parent` carrying `attribute`. */
function childWith(parent: Element, attribute: string): HTMLElement | null {
  return (
    [...parent.children].find(
      (child): child is HTMLElement =>
        isHTMLElement(child) && child.hasAttribute(attribute)
    ) ?? null
  );
}

/** Whether the browser has a popover open, where it can say. */
function isOpen(element: HTMLElement): boolean {
  try {
    return element.matches(":popover-open");
  } catch {
    return false;
  }
}

/** Open a popover the canvas shows, where the browser has popovers. */
function show(element: HTMLElement): void {
  if (typeof element.showPopover !== "function" || isOpen(element)) return;
  element.showPopover();
}

/** Close a popover this opened, if it is still open. */
function hide(element: HTMLElement): void {
  if (typeof element.hidePopover !== "function" || !isOpen(element)) return;
  element.hidePopover();
}

/**
 * Show the dropdown of the open row: a popover where the Menu draws it as
 * one, an open fold where the fold is what shows. Answers how to take it
 * back.
 */
/** Whether a dropdown's item shows its fold rather than its popover. */
function showsFold(item: Element): boolean {
  const fold = childWith(item, FOLD);
  const view = item.ownerDocument.defaultView;
  return fold !== null && view?.getComputedStyle(fold).display !== "none";
}

function openDropdown(item: Element): (() => void) | undefined {
  const fold = childWith(item, FOLD);
  const list = childWith(item, DROPDOWN);
  if (fold !== null && showsFold(item)) {
    if (fold.hasAttribute("open")) return undefined;
    fold.setAttribute("open", "");
    return () => fold.removeAttribute("open");
  }
  if (list === null || isOpen(list)) return undefined;
  show(list);
  return () => hide(list);
}

export interface MenuCanvasEditingProps {
  readonly editor: Pick<
    EditorState,
    "document" | "selectedId" | "select" | "askSetting"
  >;
}

/** The selected Menu's links, dropdowns and phone menu, edited on the canvas. */
export function MenuCanvasEditing({
  editor,
}: MenuCanvasEditingProps): React.JSX.Element {
  const layer = React.useRef<HTMLDivElement | null>(null);
  const canvasFrame = useCanvasFrame();
  const holders = useMenuShownHolders();
  const shownLink = useHeld(holders.link);
  const shownPhone = useHeld(holders.phone);
  // Read by listeners that outlive the render that made them.
  const latest = React.useRef(editor);
  latest.current = editor;
  const rootOf = React.useCallback((): HTMLElement | null => {
    const element = layer.current;
    return element === null
      ? null
      : (overlaySpaceOf(element, CANVAS_ROOT_CLASS)?.root ?? null);
  }, []);

  // A click on a link: the Menu selected and the link's row opened, at
  // once, with focus left on the canvas, so a double-click's edit in place
  // keeps its cursor. The canvas's own click selects the Menu as well, as
  // for any block; the second click of a double-click asks nothing again.
  React.useEffect(() => {
    const root = rootOf();
    if (root === null) return;
    const clicked = (event: MouseEvent): void => {
      if (event.detail > 1) return;
      // A click with Shift, Ctrl or Cmd adds to the selection or takes from
      // it, as on any block: no row is asked for, which would select the
      // Menu alone.
      if (event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) {
        return;
      }
      const { document, askSetting, select } = latest.current;
      const found = clickedLink(event.target, document);
      if (found === null) return;
      if (askSetting === undefined) {
        select(found.menu);
        return;
      }
      askSetting(found.menu, {
        tab: "content",
        id: "links",
        item: found.link,
        focus: false,
      });
    };
    root.addEventListener("click", clicked);
    return () => root.removeEventListener("click", clicked);
  }, [rootOf, canvasFrame]);

  const selected =
    editor.selectedId !== null &&
    findNode(editor.document.nodes, editor.selectedId)?.type === MENU_BLOCK
      ? editor.selectedId
      : null;
  // Only what the selected Menu's own panel shows open.
  const openLink = shownLink?.menu === selected ? shownLink.link : null;
  const phoneOpen = selected !== null && shownPhone === selected;

  // The open row's dropdown, kept open while the canvas draws again; the one
  // it opened closed again once the link sits in another, or in none (moved
  // out of its dropdown).
  React.useEffect(() => {
    if (selected === null || openLink === null) return;
    let opened: { item: Element | null; asFold: boolean } = {
      item: null,
      asFold: false,
    };
    let undo: (() => void) | undefined;
    const apply = (): void => {
      const root = rootOf();
      const menu = root === null ? null : menuElement(root, selected);
      const item = menu === null ? null : dropdownItemOf(menu, openLink);
      // A fold where the Menu shows folds (its phone menu, or a browser with
      // no popover), else a popover: "Show ☰ menu on" changed at the same
      // width turns one into the other on the same item.
      const asFold = item !== null && showsFold(item);
      if (item === opened.item && asFold === opened.asFold) return;
      undo?.();
      opened = { item, asFold };
      undo = item === null ? undefined : openDropdown(item);
    };
    apply();
    const stop = watchCanvasFor(() => layer.current, apply);
    return () => {
      stop?.();
      undo?.();
    };
  }, [selected, openLink, rootOf, canvasFrame]);

  // The selected Menu's phone menu, heard opening and closing on the canvas
  // whatever the Preview says, so the Preview follows the canvas's own ☰
  // and Close: the panel the canvas draws now, a Menu drawn again (moved in
  // Layers, say) having a new one.
  React.useEffect(() => {
    if (selected === null) return;
    let current: HTMLElement | null = null;
    const toggled = (event: Event): void => {
      if (event.target !== current) return;
      const state = (event as Event & { newState?: string }).newState;
      if (state === "open") holders.phone.set(selected);
      else if (state === "closed" && holders.phone.get() === selected) {
        holders.phone.set(null);
      }
    };
    const apply = (): void => {
      const panel = panelOf(rootOf(), selected);
      if (panel === current) return;
      current?.removeEventListener("toggle", toggled);
      current = panel;
      current?.addEventListener("toggle", toggled);
    };
    apply();
    const stop = watchCanvasFor(() => layer.current, apply);
    return () => {
      stop?.();
      current?.removeEventListener("toggle", toggled);
    };
  }, [selected, rootOf, canvasFrame, holders.phone]);

  // The phone menu, open while the Preview says so, on the panel the canvas
  // draws now; shut again once it says Closed.
  React.useEffect(() => {
    if (selected === null || !phoneOpen) return;
    let current: HTMLElement | null = null;
    const apply = (): void => {
      const panel = panelOf(rootOf(), selected);
      if (panel === current) return;
      current = panel;
      if (panel === null) return;
      // The panel's Close takes focus as it opens, for a visitor; here the
      // author stays where they chose Open.
      const focused = layer.current?.ownerDocument.activeElement;
      show(panel);
      if (isHTMLElement(focused)) focused.focus({ preventScroll: true });
    };
    apply();
    const stop = watchCanvasFor(() => layer.current, apply);
    return () => {
      stop?.();
      if (current !== null) hide(current);
    };
  }, [selected, phoneOpen, rootOf, canvasFrame]);

  return <div ref={layer} hidden data-menu-canvas-editing="" />;
}
