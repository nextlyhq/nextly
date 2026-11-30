/**
 * Whether a block draws an icon of its own beside its text (a Button's): one
 * is chosen, or bound to a field that gives one.
 *
 * One answer for the Style tab, which shows Style › Icon's Size and Gap only
 * then, and for Page checks, which then names an icon-only Button by its
 * Screen reader label: the two can't disagree about which buttons have one.
 *
 * @module inspector/style-inspector/icon-chosen
 */
import type { BlockNode } from "@nextlyhq/blocks-engine";

export function iconChosen(node: BlockNode): boolean {
  const icon = node.props.icon;
  return (
    (typeof icon === "string" && icon.trim() !== "") ||
    node.bindings?.icon !== undefined
  );
}
