/**
 * `core/icon` — one symbol from an icon set, drawn as inline SVG.
 *
 * The document stores an id (`lucide:star`) and the page context resolves it,
 * so the set is the host's: a published page resolves it on the server and
 * ships no script, and the editor's canvas resolves it from the same data,
 * loaded when first needed.
 *
 * Three ways to use it, told apart by the markup assistive technology reads:
 * decorative, hidden; named, an image with its name; linked, a link named by
 * the label, or by the icon's own name when there is none. Whether an icon
 * is decorative is the author's choice (`decorative`); an icon stored before
 * that choice existed reads as it always did, decorative while it has no
 * label and named once it has one. A linked icon is never decorative: it is
 * a link, and a link a screen reader cannot hear cannot be followed.
 *
 * @module blocks/icon
 */
import { type BlockDefinition, defineBlock } from "@nextlyhq/blocks-engine";
import type { ReactElement } from "react";

import type { BlockRenderArgs, PageContext, ResolvedIcon } from "../context";
import { drawLink } from "../link-element";

import { MEDIA } from "./categories";
import {
  canLink,
  isPresent,
  LINK_PROPS,
  linkFor,
  readClaimOf,
  text,
  type LinkProps,
} from "./props";

export interface IconProps extends LinkProps {
  /** The icon, as `<set>:<name>`: `lucide:star`. */
  icon?: string;
  /** What a screen reader says in place of the icon, when it is named. */
  label?: string;
  /**
   * Whether the icon only decorates, and so is hidden from screen readers.
   * Unset on an icon stored before the choice existed: decorative while its
   * label is empty, as it read then.
   */
  decorative?: boolean;
}

/**
 * Whether an icon is decorative: the author's choice, or, unchosen, whether
 * its label is empty. One answer for the page and the block's upgrade, which
 * writes the choice an icon stored without one reads as.
 */
function iconIsDecorative(props: {
  readonly decorative?: unknown;
  readonly label?: unknown;
}): boolean {
  return typeof props.decorative === "boolean"
    ? props.decorative
    : text(props.label).trim() === "";
}

/** An icon's name as a person would say it: `circle-arrow-up` → "Circle arrow up". */
export function iconSpokenName(name: string): string {
  const words = name.replace(/-/g, " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * The SVG for a resolved icon, sized by the text around it (1em) and drawn in
 * its colour, so Style's font size and colour size and colour it.
 *
 * The body is the host's own icon data, never author input, which is why it
 * is written as markup: an icon set is SVG, and rebuilding it element by
 * element would restate the set's format here. `label` makes it an image with
 * that name; without one it is hidden from assistive technology, as a
 * decorative glyph or one inside a link that is named instead.
 *
 * Exported to the Button, which draws its icon the same way, so the two can
 * never draw one icon differently. The blocks entry names its exports, so
 * this stays inside the package.
 */
export function renderIconSvg(
  resolved: ResolvedIcon,
  options: { readonly label?: string; readonly className?: string } = {}
): ReactElement {
  const named = options.label !== undefined && options.label !== "";
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox={resolved.viewBox}
      width="1em"
      height="1em"
      fill={resolved.stroked ? "none" : "currentColor"}
      {...(resolved.stroked
        ? {
            stroke: "currentColor",
            strokeWidth: 2,
            strokeLinecap: "round" as const,
            strokeLinejoin: "round" as const,
          }
        : // A filled icon says it has no stroke, so a page's styles setting
          // one on its SVGs or an ancestor cannot outline it: stroke is
          // inherited.
          { stroke: "none" })}
      focusable="false"
      {...(named
        ? { role: "img", "aria-label": options.label }
        : { "aria-hidden": true })}
      {...(options.className === undefined
        ? {}
        : { className: options.className })}
      dangerouslySetInnerHTML={{ __html: resolved.body }}
    />
  );
}

/**
 * The props that link an icon: an address, or an entry, which is the
 * collection and the entry together, as the renderer resolves one.
 */
const ICON_LINK_PROPS = ["href", ["entryCollection", "entryId"]] as const;

/** The icon block's type, which a list reading its links ahead asks by. */
export const ICON_TYPE = "core/icon";

/**
 * Whether an icon names one to draw, and so a link to follow. `has` says
 * whether a prop holds a value (or, for a list reading its links ahead, is
 * bound to one). Asked by the render before it resolves the icon, and by a
 * list before it reads this icon's link ahead, so the two agree on which
 * icons link. An icon the host then cannot draw still reads no link.
 */
export function iconMayDraw(has: (prop: string) => boolean): boolean {
  return has("icon");
}

export async function renderIcon({
  props,
  className,
  ctx,
  node,
}: BlockRenderArgs<IconProps>): Promise<ReactElement> {
  const id = text(props.icon);
  // A resolver that fails is the same as one that draws no such icon: the
  // page still renders, without the icon, rather than failing whole.
  const resolved =
    !iconMayDraw(prop => isPresent(props, prop)) ||
    ctx.resolveIcon === undefined
      ? null
      : await ctx.resolveIcon(id).catch(() => null);
  // An icon this host does not draw: an empty, unnamed element, so the block
  // keeps its place to be selected and the page shows nothing in its stead.
  // Decided before the link is resolved, so an icon that draws nothing spends
  // none of the page's reads on an entry's address it would not use.
  if (resolved === null) {
    return <span className={className} aria-hidden="true" />;
  }
  const label = text(props.label);
  // Claimed as this block's, so a page past its allowance names it.
  const link = await linkFor(props, (collection, entryId) =>
    ctx.resolveEntryPath(collection, entryId, readClaimOf(node))
  );
  if (link === undefined) {
    // Decorative, hidden; named, by its name, or by the icon's own name
    // while the author has given none, so an image is never left unnamed.
    return iconIsDecorative(props)
      ? renderIconSvg(resolved, { className })
      : renderIconSvg(resolved, {
          label: label.trim() === "" ? iconSpokenName(resolved.name) : label,
          className,
        });
  }
  // A link is named by the label, or by the icon's own name when the author
  // gave none: a link with no name is announced only as "link".
  // A page of the site moves without a reload where the route turned it on.
  return drawLink(
    ctx.link,
    {
      className,
      ...link,
      "aria-label": label === "" ? iconSpokenName(resolved.name) : label,
    },
    renderIconSvg(resolved)
  );
}

/**
 * Version 1 to 2: whether the icon is decorative becomes a choice of its own.
 * An icon with a label stored is written as named, as it read. One with none
 * is left without the choice: a binding may fill its label, and bindings are
 * filled after the upgrade, so the page goes on reading it as before
 * (`iconIsDecorative`), named once its label holds words, hidden while not.
 */
function fromVersion1(props: Record<string, unknown>): Record<string, unknown> {
  return typeof props.decorative === "boolean" || iconIsDecorative(props)
    ? props
    : { ...props, decorative: false };
}

/**
 * The block's own look: an inline box the size of the text, so an icon sits
 * on a line beside words and Style's font size sizes it.
 */
const ICON_BASE_STYLES = {
  base: {
    base: {
      display: "inline-flex",
      fontSize: "1.5rem",
    },
  },
} as const;

// Defined against the ENGINE's `defineBlock`, as every core block is, so the
// library carries no dependency on the plugin SDK.
export const icon: BlockDefinition<IconProps, PageContext> = defineBlock({
  name: ICON_TYPE,
  version: 2,
  migrate: { 1: fromVersion1 },
  description: "A symbol, decorative or labelled.",
  editor: {
    label: "Icon",
    icon: "star",
    category: MEDIA,
    keywords: ["symbol", "glyph", "svg"],
  },
  baseStyles: ICON_BASE_STYLES,
  props: {
    // Its size is in Style › Size, which the field points to.
    icon: { label: "Icon", role: "content", type: "icon", display: "sized" },
    // Whether screen readers skip the icon or hear its name. Not offered
    // for a linked icon, which is always named: a link a screen reader
    // cannot hear cannot be followed.
    decorative: {
      label: "Decorative",
      role: "content",
      type: "checkbox",
      // On, how to name it instead; off, how it is read, never "turn off".
      hint: "Hidden from screen readers. Turn off to name it for what it means.",
      hintOff:
        "Screen readers read out the label below, or the icon's name until you give one.",
      onlyWithout: ICON_LINK_PROPS,
    },
    // Offered while the icon is named, while its label holds words or a
    // binding fills it, and always once it links somewhere.
    label: {
      label: "Screen reader label",
      role: "content",
      type: "text",
      // A name read out in place of the icon: a few words, in any language.
      maxLength: 200,
      hint: "Say what the icon means here, or where its link goes, for screen readers.",
      onlyWhen: { decorative: [false] },
      alsoWhenSet: [...ICON_LINK_PROPS, "label"],
    },
    ...LINK_PROPS,
  },
  // A new icon is decorative until the author names it.
  defaultProps: { icon: "lucide:star", label: "", decorative: true },
  example: { props: { icon: "lucide:star", label: "", decorative: true } },
  supports: {
    typography: true,
    color: true,
    background: true,
    spacing: true,
    dimensions: true,
    border: true,
    // A box casts a shadow, as a container's or a button's does.
    shadow: true,
    effects: true,
    position: true,
  },
  // Phrasing, so it sits on a line beside words; interactive only when it
  // links, so an unlinked icon can still go inside a link.
  contentModel: props =>
    canLink(props)
      ? { is: ["flow", "phrasing", "interactive"] }
      : { is: ["flow", "phrasing"] },
  rendersNothing: props => text(props.icon) === "",
  render: renderIcon,
});
