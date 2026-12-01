/**
 * The icon the selected block's styles give it, for its Content tab: a Button
 * wearing a block style that carries an icon draws that icon until it sets
 * its own, and its Icon control then offers "No icon" to remove it here.
 *
 * Read by the renderer's own rule (`styleIconsOf`), from the site's styles
 * the inspector is handed, so the tab and the canvas agree on it.
 *
 * @module inspector/content/block-style-icon
 * @experimental Settles with button styles that carry an icon.
 */
import {
  findNode,
  styleIconsOf,
  type BlockDocument,
  type NamedClass,
  type StyleIcon,
} from "@nextlyhq/blocks-engine";
import * as React from "react";

/** The selected block's style icon, or `undefined` for none. */
export const BlockStyleIconContext: React.Context<StyleIcon | undefined> =
  React.createContext<StyleIcon | undefined>(undefined);

/** The icon a block's styles give it, or `undefined` for none. */
export function blockStyleIcon(
  document: BlockDocument,
  nodeId: string,
  library: readonly NamedClass[] | undefined
): StyleIcon | undefined {
  const node = findNode(document.nodes, nodeId);
  if (node === undefined) return undefined;
  return styleIconsOf(library)?.(node);
}
