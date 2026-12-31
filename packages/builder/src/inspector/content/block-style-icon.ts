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

/** Each library's reading, kept while the library is the same list. */
const READINGS = new WeakMap<
  readonly NamedClass[],
  ReturnType<typeof styleIconsOf>
>();

/**
 * The library read once per list, so a panel asking on every draw reads it
 * once, and the same icon comes back as the same value.
 */
function readingOf(
  library: readonly NamedClass[]
): ReturnType<typeof styleIconsOf> {
  if (READINGS.has(library)) return READINGS.get(library);
  const reading = styleIconsOf(library);
  READINGS.set(library, reading);
  return reading;
}

/** The icon a block's styles give it, or `undefined` for none. */
export function blockStyleIcon(
  document: BlockDocument,
  nodeId: string,
  library: readonly NamedClass[] | undefined
): StyleIcon | undefined {
  if (library === undefined) return undefined;
  const reading = readingOf(library);
  if (reading === undefined) return undefined;
  const node = findNode(document.nodes, nodeId);
  return node === undefined ? undefined : reading(node);
}
