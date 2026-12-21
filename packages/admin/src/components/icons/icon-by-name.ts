/**
 * The icon this admin draws for an icon name that arrives as a string: a
 * plugin's `appearance.icon`, a plugin menu item's `icon`, a remembered rail
 * entry's icon.
 *
 * One lookup for every place that draws such a name, so whether a name is
 * drawable has one answer. `@nextlyhq/admin/testing` asks the same question
 * through `adminDrawsIcon`, which is what lets a plugin's own test refuse a
 * name this admin would quietly replace with its fallback.
 *
 * Its own module rather than a line in the barrel, because it reads the
 * barrel's exports and a module cannot look itself up.
 *
 * @module components/icons/icon-by-name
 */
import type { ElementType } from "react";

import * as Icons from "./index";

const BY_NAME = Icons as unknown as Readonly<
  Record<string, ElementType | undefined>
>;

/**
 * The icon the barrel exports under `name`, or undefined when it carries no
 * such icon. The caller decides the fallback, since what reads right differs
 * by surface.
 */
export function iconByName(name: string): ElementType | undefined {
  return BY_NAME[name];
}
