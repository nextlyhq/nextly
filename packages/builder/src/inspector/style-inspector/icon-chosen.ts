/**
 * Whether a block draws an icon beside its text (a Button's): its own, chosen
 * or bound to a field that gives one, or, while it sets none and isn't set to
 * "No icon", the icon of the block style it wears.
 *
 * One answer for the Style tab, which shows Style › Icon's Size and Gap only
 * then, and for Page checks, which then names an icon-only Button by its
 * Screen reader label: the two can't disagree about which buttons have one.
 * The style's part is the renderer's own rule (`drawnIcon`), so the panels
 * and the page agree on it too.
 *
 * @module inspector/style-inspector/icon-chosen
 */
import {
  drawnIcon,
  styleIconsOf,
  type BlockNode,
  type NamedClass,
} from "@nextlyhq/blocks-engine";

export function iconChosen(
  node: BlockNode,
  /** The site's styles, whose icon a block wearing one draws. */
  library?: readonly NamedClass[]
): boolean {
  if (node.bindings?.icon !== undefined) return true;
  const style =
    library === undefined ? undefined : styleIconsOf(library)?.(node);
  return drawnIcon(node.props, style) !== null;
}

/**
 * Whether Style › Icon's Size and Gap show for a block: in a style editor
 * offering the block's icon, whether or not the style has one, since they
 * size a button's own icon too; elsewhere while it draws one.
 */
export function iconShown(
  node: BlockNode,
  options:
    | {
        readonly iconOffered?: boolean;
        readonly classLibrary?: readonly NamedClass[];
      }
    | undefined
): boolean {
  return (
    options?.iconOffered === true || iconChosen(node, options?.classLibrary)
  );
}
