/**
 * `@nextlyhq/admin/testing`: a widget's card drawn as the dashboard draws it,
 * the board of every widget's preview cases the browser tests check for
 * accessibility, and whether the admin draws an icon a plugin names. For
 * tests; never imported by the admin itself.
 *
 * The card is resolved from the widget's published definition by the admin's
 * own `resolveDashboardWidgets` and drawn by its own `WidgetRenderer` inside
 * the real frame, so a test sees what a reader would, in each state the
 * card's answer can put it in.
 *
 * @module testing
 * @experimental Until the widget SDK's test helpers settle.
 */
import type { WidgetSlot } from "nextly/widget-result";
import type { ComponentType, JSX } from "react";

import { resolveDashboardWidgets } from "./components/features/widgets/resolve-widgets";
import { WidgetRenderer } from "./components/features/widgets/WidgetRenderer";
import { iconByName } from "./components/icons/icon-by-name";
import { registerComponent } from "./lib/plugins/component-registry";
// The admin's one name for a widget as the registry publishes it.
import type { RegisteredWidgetMeta } from "./types/branding";

/**
 * A card's grid size, `w` columns by `h` rows, and the tier the dashboard's
 * width draws it at, medium when left out. The card is drawn at that tier; its
 * height is its content's, whatever `h` says.
 */
interface CardSize {
  w: number;
  h: number;
  tier?: "small" | "medium" | "large";
}

export interface WidgetCardElementOptions {
  /** The widget as the registry publishes it. */
  definition: RegisteredWidgetMeta;
  /** What the card is drawn with: its answer, or none while it loads. */
  slot: WidgetSlot | undefined;
  /** The card's size; the widget's starting size when left out. */
  size?: CardSize;
  /** The colour scheme the card is drawn in. */
  theme?: "light" | "dark";
  /** The component a view of the widget's own draws with, registered at its path. */
  component?: ComponentType<never>;
}

/**
 * The element a test renders: the card inside the frame, in the admin's own
 * scope and the theme given.
 */
export function widgetCardElement(
  options: WidgetCardElementOptions
): JSX.Element {
  const { definition } = options;
  if (options.component !== undefined && definition.component !== undefined) {
    registerComponent(definition.component, options.component);
  }
  const [widget] = resolveDashboardWidgets([definition], () => true);
  if (widget === undefined) {
    throw new Error(`widgetCardElement: ${definition.id} could not be drawn`);
  }
  return (
    <div
      className={`nextly-admin${options.theme === "dark" ? " dark" : ""}`}
      data-theme={options.theme ?? "light"}
    >
      <WidgetRenderer
        definition={widget}
        slot={options.slot}
        // The tier the card's size is drawn at, medium when left out; its rows are its
        // "Number of entries", whatever its size, as a card is as tall as its content.
        tier={options.size?.tier ?? "medium"}
      />
    </div>
  );
}

/**
 * Every widget the reader may see, drawn from its preview cases in each state,
 * with an accessibility check of each drawn state. Drawn inside the admin by
 * the browser tests' own page, on a development server, which alone serves its
 * read.
 *
 * @experimental For tests; its markup is what the browser tests read.
 */
export { WidgetPreviewBoard } from "./components/features/widgets/preview/WidgetPreviewBoard";

/**
 * Whether this admin draws the icon `name`, by the same lookup the rail, the
 * plugin menus and the plugin tiles use. A name it does not carry is drawn as
 * a generic fallback, without a word, so a plugin's test asks here rather
 * than finding out from a screenshot.
 *
 * @experimental Until the plugin SDK's test helpers settle.
 */
export function adminDrawsIcon(name: string): boolean {
  return iconByName(name) !== undefined;
}
