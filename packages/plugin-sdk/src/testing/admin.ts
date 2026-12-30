/**
 * `@nextlyhq/plugin-sdk/testing/admin`: a widget's card drawn as the dashboard
 * draws it, for a test to render, in any state the card can be in.
 *
 * ```tsx
 * import { render } from "@testing-library/react";
 * import { renderWidgetCard } from "@nextlyhq/plugin-sdk/testing/admin";
 *
 * render(renderWidgetCard(ordersWidget, { state: "ready", data: { total: 3 } }));
 * // or what a load answered, as runWidgetLoad returns it:
 * render(renderWidgetCard(ordersWidget, { result: await runWidgetLoad(t, ordersWidget, { as }) }));
 * ```
 *
 * The card is described as the registry publishes the widget and drawn by the
 * admin's own renderer inside the real frame; for tests, never production.
 *
 * `iconsTheAdminCannotDraw` lists the icon names a plugin declares that the
 * admin would draw as its generic fallback:
 *
 * ```ts
 * expect(iconsTheAdminCannotDraw(myPlugin())).toEqual([]);
 * ```
 *
 * @experimental Until the widget SDK's test helpers settle.
 */
import { adminDrawsIcon, widgetCardElement } from "@nextlyhq/admin/testing";
import type { AnyWidget, PluginDefinition, WidgetData } from "nextly";
// The card helpers' own entry, not `nextly/testing`: that entry's harness
// refuses to load where `window` is defined, so a card test under jsdom could
// not import this module through it.
import {
  publishedWidgetDefinition,
  widgetCardSlot,
  type WidgetLoadResult,
} from "nextly/testing/widget-card";
import type { ComponentType, JSX } from "react";

/** A card's states: each a load can answer, and `loading`, which only a card shows. */
export type WidgetCardState = WidgetLoadResult<unknown>["state"] | "loading";

/** The card a hand-made case draws: a state, and what that state carries. */
type HandMade<W> =
  | { state: "loading" }
  | { state: "ready" | "empty"; data: WidgetData<W> }
  | { state: "needs-setting"; setting: string }
  | { state: "unavailable" | "not-shown" }
  | { state: "error"; error: string };

export type RenderWidgetCardOptions<W> = (
  | { result: WidgetLoadResult<W> }
  | HandMade<W>
) & {
  /** The card's size, and the tier it is drawn at; the widget's starting size when left out. */
  size?: { w: number; h: number; tier?: "small" | "medium" | "large" };
  /** The colour scheme the card is drawn in; light when left out. */
  theme?: "light" | "dark";
  /** The component a view of the widget's own draws with. */
  component?: ComponentType<never>;
};

/** The card's element, for a test to render with its own renderer. */
export function renderWidgetCard<W extends AnyWidget>(
  widget: W,
  options: RenderWidgetCardOptions<W>
): JSX.Element {
  const shown: WidgetLoadResult<W> | { state: "loading" } =
    "result" in options ? options.result : options;
  return widgetCardElement({
    definition: publishedWidgetDefinition(widget),
    slot: widgetCardSlot(widget, shown),
    ...(options.size === undefined ? {} : { size: options.size }),
    ...(options.theme === undefined ? {} : { theme: options.theme }),
    ...(options.component === undefined
      ? {}
      : { component: options.component }),
  });
}

/** A menu item as a plugin definition declares it. */
type DeclaredMenuItem = NonNullable<
  NonNullable<NonNullable<PluginDefinition["contributes"]>["admin"]>["menu"]
>[number];

/**
 * Each menu item's icon, then its children's, depth first: the sidebar draws a
 * child's icon too, so a child is checked like its parent.
 */
function menuIcons(items: readonly DeclaredMenuItem[]): (string | undefined)[] {
  return items.flatMap(item => [item.icon, ...menuIcons(item.children ?? [])]);
}

/**
 * The icon names `plugin` declares for the admin's sidebar and menus that the
 * admin does not carry, in the order declared: its own icon
 * (`admin.appearance.icon`), its menu items' and their children's, at any
 * depth (`contributes.admin.menu`), its person's-menu item's
 * (`contributes.admin.header.item`), and its Settings pages'
 * (`contributes.admin.settingsPages`). The admin draws
 * each such name as a generic fallback, so an empty list is the passing
 * answer.
 *
 * Read from the definition itself, so a test of it cannot drift from what the
 * plugin declares, and checked by the admin's own lookup (`adminDrawsIcon`).
 *
 * @experimental Until the plugin SDK's test helpers settle.
 */
export function iconsTheAdminCannotDraw(plugin: PluginDefinition): string[] {
  const admin = plugin.contributes?.admin;
  const declared = [
    plugin.admin?.appearance?.icon,
    ...menuIcons(admin?.menu ?? []),
    admin?.header?.item?.icon,
    // The pages it hosts in Settings, each drawn with its icon in the menu.
    ...(admin?.settingsPages ?? []).map(page => page.icon),
  ];
  return declared.filter(
    (name): name is string => name !== undefined && !adminDrawsIcon(name)
  );
}
