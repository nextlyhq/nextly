/**
 * `core/button` — a call to action.
 *
 * Renders an ANCHOR when it navigates and a BUTTON when it does not, which is
 * the rule assistive technology and keyboard users depend on: a link is
 * followed and appears in a link list, a button is activated. A styled `<div>`
 * that looks like a button, or an anchor with no `href`, is reachable by neither.
 *
 * @module blocks/button
 */
import {
  type BlockDefinition,
  type BlockNode,
  defineBlock,
  drawnIcon,
  type StyleIcon,
} from "@nextlyhq/blocks-engine";
import type { ReactElement, ReactNode } from "react";

import type { BlockRenderArgs, PageContext } from "../context";
import { drawLink } from "../link-element";

import { INTERACTIVE } from "./categories";
import { renderIconSvg } from "./icon";
import { buttonLooks } from "./looks";
import {
  boundText,
  canLink,
  LINK_PROPS,
  linkFor,
  oneOf,
  readClaimOf,
  text,
} from "./props";

/** The button's HTML behaviour when it is not a link. */
export const BUTTON_TYPES = ["button", "submit", "reset"] as const;

/**
 * The settings a Button offers only while it has no link (its type, and
 * Disabled): a typed address, or an entry, which is the collection and the
 * entry together, as the renderer resolves one.
 */
const ONLY_WITHOUT_A_LINK = ["href", ["entryCollection", "entryId"]] as const;

/** Where a button's icon sits beside its label. */
const BUTTON_ICON_PLACES = ["before", "after"] as const;

export interface ButtonProps {
  /** The visible label. */
  label?: string;
  /** Where it goes. With a destination it is a link; without, a button. */
  href?: string;
  /** An entry to link to, resolved to a path through the host. */
  entryCollection?: string;
  /** The entry's id, used with `entryCollection`. */
  entryId?: string;
  /** Where the link opens. */
  target?: "_self" | "_blank";
  /** Extra `rel` tokens; `noopener noreferrer` are added for `_blank`. */
  rel?: string;
  /** The `type` attribute when this renders as a button. */
  type?: "button" | "submit" | "reset";
  /** An accessible name, when the visible label is not descriptive enough. */
  ariaLabel?: string;
  /**
   * An icon drawn beside the label, by id (`lucide:arrow-right`), as the Icon
   * block stores it.
   * @experimental
   */
  icon?: string;
  /**
   * Which side of the label the icon sits on. After, by default.
   * @experimental
   */
  iconPlace?: "before" | "after";
  /**
   * Visitors can't press it: drawn as a real disabled `<button>`, wearing its
   * styles' Disabled values. Read only while it has no link, since a link
   * can't be disabled on the web.
   * @experimental
   */
  disabled?: boolean;
}

/**
 * The icon the button draws, with its place, or `null` for none: its own,
 * over the icon of the style it wears, by the one rule (`drawnIcon`); none
 * where it is set to "No icon".
 */
function chosenIcon(
  props: ButtonProps,
  node: BlockNode,
  ctx: PageContext
): StyleIcon | null {
  return drawnIcon(props, ctx.styleIcon?.(node));
}

/**
 * The button's icon drawn, or `null` for none: no icon chosen, a host with
 * no icon set, or one this host can't draw. A resolver that fails is the
 * same as one that draws no such icon, so the button still renders, as it
 * would without.
 */
async function buttonIcon(
  chosen: StyleIcon | null,
  ctx: PageContext,
  partClass: (name: string) => string
): Promise<ReactElement | null> {
  if (chosen === null || ctx.resolveIcon === undefined) return null;
  const resolved = await ctx.resolveIcon(chosen.icon).catch(() => null);
  // Drawn with no name, so it is hidden from screen readers: the label, or
  // the Screen reader label of an icon-only button, names the button.
  return resolved === null
    ? null
    : renderIconSvg(resolved, { className: partClass("icon") });
}

/**
 * The label with the icon on its side, before or after it, or the label
 * alone where there is no icon.
 */
function beside(
  label: ReactNode,
  icon: ReactElement | null,
  place: StyleIcon["iconPlace"] | undefined
): ReactNode {
  if (icon === null) return label;
  return place === "before" ? (
    <>
      {icon}
      {label}
    </>
  ) : (
    <>
      {label}
      {icon}
    </>
  );
}

/**
 * What a Button set to Disabled carries: nothing unless it is, so a Button
 * that can be pressed renders exactly as one did before the setting existed.
 *
 * - Only while it has no link, read as every linking block reads one
 *   (`canLink`): an address that draws no link (spaces, a refused scheme)
 *   is none, and an entry counts even when it can't be found today, so a
 *   switch left on from before the link was added never draws a button
 *   nobody can switch back on.
 * - On the editor's canvas, `aria-disabled` instead of `disabled`: a
 *   disabled control receives no clicks, and the canvas selects a block by
 *   its click. It wears the same Disabled look, since the state's rule
 *   matches either. A preview of a working draft draws `disabled`, as the
 *   published page does.
 */
function disabledAttributes(
  props: ButtonProps,
  ctx: PageContext
): { disabled?: true; "aria-disabled"?: "true" } {
  if (props.disabled !== true || canLink(props)) return {};
  return ctx.canvas === true ? { "aria-disabled": "true" } : { disabled: true };
}

export async function renderButton({
  props,
  className,
  ctx,
  node,
  bound,
  partClass,
}: BlockRenderArgs<ButtonProps>): Promise<ReactElement> {
  // A bound date keeps its machine-readable value inside the button or link.
  const label = boundText(text(props.label), bound?.label);
  // Where it goes, read as every linking block reads it.
  // Claimed as this block's, so a page past its allowance names it.
  const link = await linkFor(props, (collection, id) =>
    ctx.resolveEntryPath(collection, id, readClaimOf(node))
  );
  const ariaLabel = text(props.ariaLabel);
  const chosen = chosenIcon(props, node, ctx);
  const icon = await buttonIcon(chosen, ctx, partClass);
  const shared = {
    // With an icon, the button also wears the part that lays the icon and
    // the label out on one line. Without one, nothing is added, so a Button
    // with no icon renders exactly as it did before icons existed.
    className:
      icon === null ? className : `${className} ${partClass("with-icon")}`,
    ...(ariaLabel === "" ? {} : { "aria-label": ariaLabel }),
  };
  const content = beside(label, icon, chosen?.iconPlace);

  if (link === undefined) {
    return (
      <button
        {...shared}
        type={oneOf(props.type, BUTTON_TYPES, "button")}
        {...disabledAttributes(props, ctx)}
      >
        {content}
      </button>
    );
  }

  // A page of the site moves without a reload where the route turned it on.
  return drawLink(ctx.link, { ...shared, ...link }, content);
}

/**
 * The parts a Button with an icon wears, so the icon and the label sit on one
 * line, centered on each other, at every size.
 *
 * The icon's size and the gap beside it read the button's own custom
 * properties, so a value set on the button, in a state or in a look, reaches
 * them. The icon defaults to the label's size (1em), and the gap to half of
 * it.
 */
const BUTTON_PARTS = {
  "with-icon": {
    baseStyles: {
      base: {
        base: {
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          gap: "var(--nx-pb-button-icon-gap, 0.5em)",
        },
      },
    },
  },
  icon: {
    baseStyles: {
      base: {
        base: {
          width: "var(--nx-pb-button-icon-size, 1em)",
          height: "var(--nx-pb-button-icon-size, 1em)",
          // Held at its size beside a long label, which would otherwise
          // squeeze it in the row.
          minWidth: "var(--nx-pb-button-icon-size, 1em)",
        },
      },
    },
  },
} as const;

// Defined against the ENGINE's `defineBlock`, not the plugin SDK's: the engine
// declares the contract and the SDK re-exports it for third parties. The
// context is named rather than augmented, so a block compiled against the
// published types is typed the same as one compiled here. See `./index.ts`.
/**
 * What makes a call to action look like one.
 *
 * The block renders an `<a>` when it has a destination and a `<button>` when it
 * does not, and both wear this class, so these declarations have to work for
 * either element. That is why several of them look like a reset: an anchor
 * arrives underlined and an inline box, a button arrives with the user agent's
 * own font rather than the page's, and a default that fixed one would leave the
 * other visibly different from its twin.
 *
 * **Colours are tokens; the geometry is literal.** The same split `core/card`
 * makes, for the same reason: `color.primary` and `color.background` are in the
 * default token set and carry per-mode values, so a literal would be wrong in
 * whichever of light and dark it was not picked for. No radius or button-scale
 * token is guaranteed to exist, so those stay values.
 *
 * `color.background` as the foreground is deliberate rather than convenient. It
 * is the page's ground, so it sits at the opposite pole from `color.text` in
 * both modes and therefore contrasts with a saturated `color.primary` in both —
 * white on blue in light, near-black on light blue in dark. A literal white
 * would fail the second.
 *
 * There is one look rather than a set of variants, because `type` here is the
 * HTML attribute — `button`, `submit`, `reset` — and not a visual kind. A block
 * default is keyed by block TYPE, so it could not tell variants apart even if
 * they existed.
 */
/**
 * What a primary action looks like, stated once.
 *
 * Exported because `core/form` renders one too. A form's submit IS a button in
 * every sense an author cares about, and two blocks describing that appearance
 * separately would drift into two different-looking primary actions on one
 * page — which is what happened while the form styled nothing and a host reset
 * left its submit as plain text beside this control.
 */
export const BUTTON_BASE_STYLES = {
  base: {
    base: {
      display: "inline-block",
      // Centred, as a user agent centres a `<button>` and not an `<a>`: given
      // any width beyond its label (full width, a set width), a link-button's
      // label would otherwise sit at the start while a button's sat centred.
      textAlign: "center",
      // A user agent gives `<button>` a border box and `<a>` a content box, so
      // an authored width means two different outer sizes depending only on
      // whether a destination is set. Measured with `width: 200px` and this
      // set's own inline padding: the anchor came out 232px and the button
      // 200px. Stated once here, both are the same control.
      boxSizing: "border-box",
      padding: {
        blockStart: { $token: "button.padding-y" },
        blockEnd: { $token: "button.padding-y" },
        inlineStart: { $token: "button.padding-x" },
        inlineEnd: { $token: "button.padding-x" },
      },
      backgroundColor: { $token: "color.primary" },
      color: { $token: "color.background" },
      borderRadius: "8px",
      // A user agent draws a border on `<button>` and none on `<a>`, and this
      // block renders whichever the presence of a destination selects. Left
      // alone, adding or removing a link changes the control's outline and its
      // outer size while every other declaration here says the two are one
      // presentation. Zeroed rather than set: the block states no border, so
      // the branch that would have inherited one states none either.
      border: {
        width: {
          blockStart: "0",
          blockEnd: "0",
          inlineStart: "0",
          inlineEnd: "0",
        },
        style: "none",
      },
      textDecoration: "none",
      // Every inherited typography longhand, not just family and size. A user
      // agent styles a `<button>` with its own complete font — measured against
      // an ancestor stating Georgia/20px/700/italic/2 line-height/2px tracking,
      // the anchor took all six and the button took two, so weight, style,
      // line-height and letter-spacing all differed. Adding a destination
      // changed the label's metrics, which is the one thing this set exists to
      // prevent.
      fontFamily: "inherit",
      fontSize: "inherit",
      fontWeight: "inherit",
      fontStyle: "inherit",
      lineHeight: "inherit",
      letterSpacing: "inherit",
    },
  },
} as const;

export const button: BlockDefinition<ButtonProps, PageContext> = defineBlock({
  name: "core/button",
  version: 1,
  // What an author reads, in the Add panel and the block card: one plain line.
  // What the block does, for whoever maintains it: A call to action. Renders a
  // link when it has a destination and a button when it does not, so it is
  // operable either way.
  description: "A link that looks like a button.",
  // Palette metadata. The category is imported rather than spelled here so
  // nineteen blocks cannot drift into nineteen headings; keywords are what
  // let a search for a word the description never uses still find this.
  editor: {
    label: "Button",
    icon: "button",
    category: INTERACTIVE,
    keywords: ["link", "cta", "call to action"],
    // Its looks, offered as tiles on a block already on the page.
    variations: buttonLooks(),
  },
  baseStyles: BUTTON_BASE_STYLES,
  parts: BUTTON_PARTS,
  props: {
    // A button's words: room for any language, with advice past one line.
    label: {
      label: "Label",
      role: "content",
      type: "text",
      maxLength: 200,
      actionLabel: true,
    },
    ...LINK_PROPS,
    // What the button does when it is not a link: offered only without a
    // link, to a URL or to an entry, since a link is what it then does. An
    // entry link is the collection and the entry together, as the renderer
    // resolves one.
    type: {
      label: "Button type",
      optionLabels: {
        button: "Button",
        submit: "Send form",
        reset: "Clear form",
      },
      type: "select",
      options: [...BUTTON_TYPES],
      onlyWithout: ONLY_WITHOUT_A_LINK,
      // An HTML-level detail, with the block's other HTML settings.
      group: "advanced",
    },
    ariaLabel: {
      label: "Screen reader label",
      role: "content",
      type: "text",
    },
    // Offered only without a link, as its type is: a link can't be
    // disabled, and an `<a>` made to look disabled still works.
    disabled: {
      label: "Disabled",
      type: "checkbox",
      hint: "Visitors can't press it.",
      onlyWithout: ONLY_WITHOUT_A_LINK,
    },
    // The same picker the Icon block uses, and where the icon sits.
    icon: { label: "Icon", role: "content", type: "icon" },
    iconPlace: {
      label: "Place",
      type: "select",
      options: [...BUTTON_ICON_PLACES],
      optionLabels: { before: "Before the text", after: "After the text" },
    },
  },
  defaultProps: { label: "", type: "button", iconPlace: "after" },
  // A label so a new Button is visible, and no link: an address made up here
  // would be saved as the author's own and point at a page that may not
  // exist. Page checks lists a Button with no link until one is chosen.
  example: { props: { label: "Get started" } },
  supports: {
    typography: true,
    color: true,
    background: true,
    spacing: true,
    dimensions: true,
    border: true,
    // A call to action often carries one: Style › Effects › Shadow.
    shadow: true,
    effects: true,
    position: true,
    // Style › Icon: the size of the icon beside the label and the space
    // between them, shown while the button has an icon.
    icon: true,
  },
  // A Button without a link can be disabled, and then wears its styles'
  // Disabled values; with one it is a link, which the `:disabled` rule
  // never reaches.
  mayBeDisabled: true,
  // An `<a>` or a `<button>` either way: interactive phrasing content.
  contentModel: () => ({ is: ["flow", "phrasing", "interactive"] }),
  render: renderButton,
});
