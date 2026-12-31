/**
 * How a Menu's parts look, from the Menu's own Style.
 *
 * A node's styles land on its root, and a Menu draws many elements inside
 * it. So the Menu's Style group (`menu` in the engine's catalog) writes each
 * value as a custom property on the root, and the rules here read each one
 * on the element it is for: every link, a link under the pointer, with
 * keyboard focus or pressed, the current link and area, a dropdown, "☰"
 * and "Close", and the phone panel. A dropdown's and the panel's
 * backgrounds are read by their parts' own defaults, beside the text colour
 * they keep readable on it. A custom property inherits down the
 * page, so a dropdown or a panel drawn in the top layer reads it too.
 *
 * A link's states are read on the link in that state (`:hover` on the link
 * itself), never on the menu in it: the menu hovered is any link hovered,
 * and every link would change at once.
 *
 * A value left unset reads as nothing, so a link takes the menu's own text
 * colour and no background, as it did before the menu had looks of its
 * own. A state left unset falls back to the resting value. The defaults
 * the Menu sets ({@link MENU_LOOK_DEFAULTS}) come from the site's
 * variables, so a new menu matches the site in light and dark.
 *
 * @module blocks/menu-looks
 */
import type { NodeStyles } from "@nextlyhq/blocks-engine";
import type { ReactElement } from "react";

/** A Menu's custom property for one of its Style values. */
const read = (name: string, fallback?: string): string =>
  fallback === undefined
    ? `var(--nx-pb-menu-${name})`
    : `var(--nx-pb-menu-${name},${fallback})`;

/**
 * What a new Menu's parts look like: a dropdown and the phone panel in the
 * site's page colour, rounded and with room inside; "☰" with room around
 * its words; a gap between links. No colour that isn't the site's.
 */
export const MENU_LOOK_DEFAULTS: NodeStyles = {
  base: {
    base: {
      menuGap: "1rem",
      menuDropdownBackground: { $token: "color.background" },
      menuDropdownCorners: "8px",
      menuDropdownPadding: "0.375rem",
      menuButtonCorners: "8px",
      menuButtonPadding: "0.25rem 0.5rem",
      menuPanelColor: { $token: "color.text" },
      menuPanelBackground: { $token: "color.background" },
      menuPanelPadding: "0.75rem 1rem 1.5rem",
    },
  },
};

/** A link's colour and background at rest, by the mark it wears. */
const REST = {
  link: { color: read("link-color"), background: read("link-background") },
  "current-link": {
    color: read("current-color", read("link-color")),
    background: read("current-background", read("link-background")),
  },
  "current-area": {
    color: read("area-color", read("link-color")),
    background: read("area-background", read("link-background")),
  },
} as const;

/** The link states, each with the name its Style values carry. */
const STATES = [
  [":hover", "hover"],
  [":focus-visible", "focus"],
  [":active", "pressed"],
] as const;

/** A link's colour and background in one state, else as it rests. */
function inState(
  state: string,
  rest: (typeof REST)[keyof typeof REST]
): string {
  return `color:${read(`link-${state}-color`, rest.color)};background-color:${read(`link-${state}-background`, rest.background)}`;
}

/**
 * The rules that read the Menu's Style values, for the part classes the
 * menu draws with. Hoisted once per page: every Menu's parts wear the same
 * classes.
 *
 * Each mark's rules follow the plain link's at the same weight, so the
 * current link and area keep their own look in a state the author left
 * unset. Inside a dropdown, the Links colours are unset, so its links take
 * the dropdown's own text on its own background, whatever colour the
 * menu's row is.
 */
function menuLookCss(partClass: (name: string) => string): string {
  const at = (name: string) => `.${partClass(name)}`;
  // Each control a visitor reads as a link: a link, a label-only top's
  // toggle, and a fold's summary; a mark is worn by any of them.
  const controls = [at("link"), at("toggle"), at("fold")];
  const marked = (mark: keyof typeof REST, state: string) =>
    (mark === "link" ? controls : [at(mark)])
      .map(control => `${control}${state}`)
      .join(",");
  const looks = (mark: keyof typeof REST) => [
    `${marked(mark, "")}{color:${REST[mark].color};background-color:${REST[mark].background}}`,
    ...STATES.map(
      ([selector, state]) =>
        `${marked(mark, selector)}{${inState(state, REST[mark])}}`
    ),
  ];
  const buttons = [at("menu-button"), at("close")];
  return [
    `${at("list")}{gap:.25rem ${read("gap")};justify-content:${read("align")}}`,
    `[data-nx-menu-down] ${at("list")}{gap:${read("gap")}}`,
    ...looks("link"),
    ...looks("current-link"),
    `${at("current-link")}{font-weight:${read("current-weight", "600")}}`,
    ...looks("current-area"),
    // The current section's weight where the author sets one. Unset, the
    // value falls back to `inherit`, so the link keeps the weight it took
    // before this row existed: the current page's link alone has a built-in
    // weight (600).
    `${at("current-area")}{font-weight:${read("area-weight", "inherit")}}`,
    // A ring on every control as it takes keyboard focus, in the Menu's
    // focus ring colour, else its text's.
    `${[...controls, ...buttons].map(control => `${control}:focus-visible`).join(",")}{outline:2px solid ${read("focus-ring", "currentColor")};outline-offset:2px}`,
    `${at("dropdown")}{--nx-pb-menu-link-color:initial;--nx-pb-menu-link-background:initial;border-radius:${read("dropdown-radius")};box-shadow:${read("dropdown-shadow")};padding:${read("dropdown-padding")}}`,
    `${buttons.join(",")}{color:${read("button-color")};background-color:${read("button-background")};border-radius:${read("button-radius")};padding:${read("button-padding")}}`,
    `${at("phone-menu")}{padding:${read("panel-padding")}}`,
  ].join("");
}

/** The Menu's look rules, hoisted and deduped to one copy per page. */
export function MenuLooks({
  partClass,
}: {
  readonly partClass: (name: string) => string;
}): ReactElement {
  return (
    <style href="nx-menu-looks" precedence="default">
      {menuLookCss(partClass)}
    </style>
  );
}
