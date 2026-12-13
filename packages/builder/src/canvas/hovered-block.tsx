"use client";

/**
 * Which block the author is pointing at from outside the canvas, so the canvas
 * can outline it.
 *
 * Layers sets it while the pointer is over a row, and the canvas marks read
 * it: hovering a row outlines its block on the page, which is how an author
 * finds which of five "Text" rows is the one they mean. One value for every
 * surface that points at a block, so a canvas hover style drawn later reads
 * the same answer rather than a second one.
 *
 * **Held outside React state on purpose.** The pointer crosses rows far more
 * often than anything else in the editor changes, and a value held in the
 * editor's state would re-render the whole editor, the canvas included, on
 * every row it crossed. Here only the two readers re-render: the row being
 * left and entered, and the marks.
 *
 * @module hovered-block
 */
import * as React from "react";

import {
  createValueHolder,
  nowhereHolder,
  type ValueHolder,
} from "./value-holder";

/** The hovered block, readable and writable by any surface under one editor. */
export type HoveredBlock = ValueHolder<string>;

const HoveredBlockContext = React.createContext<HoveredBlock>(nowhereHolder());

/**
 * The block the canvas is offering "Use light text" for, while it is the one
 * selected: the block card marks it with the contrast warning, so the panel
 * and the canvas say the same thing about it. Shared beside the hovered block,
 * as both are canvas facts the panels read.
 */
export type LightTextWarning = ValueHolder<string>;

const LightTextWarningContext =
  React.createContext<LightTextWarning>(nowhereHolder());

/**
 * What a Menu's panel shows open, for the canvas to show it too: the link
 * whose row is open (its dropdown drawn open), and the Menu whose phone
 * menu's Preview is Open, each named with its Menu, so the canvas shows it
 * only on that one. Set by the panel, read by the canvas, and set back to
 * nothing by the canvas where the author closes the phone menu there. On the
 * canvas only: nothing is stored, and the page a visitor gets starts closed.
 */
export interface MenuShown {
  readonly link: ValueHolder<{ readonly menu: string; readonly link: string }>;
  /** The Menu whose phone menu shows open. */
  readonly phone: ValueHolder<string>;
}

const MenuShownContext = React.createContext<MenuShown>({
  link: nowhereHolder(),
  phone: nowhereHolder(),
});

/**
 * Shares one hovered block with everything under it: the panels and the
 * canvas of one editor. A host with two editors gives each its own.
 */
export function HoveredBlockProvider({
  children,
}: {
  children: React.ReactNode;
}): React.JSX.Element {
  const [hovered] = React.useState(() => createValueHolder<string>());
  const [warning] = React.useState(() => createValueHolder<string>());
  const [menu] = React.useState<MenuShown>(() => ({
    link: createValueHolder<{ readonly menu: string; readonly link: string }>(
      (a, b) => a.menu === b.menu && a.link === b.link
    ),
    phone: createValueHolder<string>(),
  }));
  return (
    <HoveredBlockContext.Provider value={hovered}>
      <LightTextWarningContext.Provider value={warning}>
        <MenuShownContext.Provider value={menu}>
          {children}
        </MenuShownContext.Provider>
      </LightTextWarningContext.Provider>
    </HoveredBlockContext.Provider>
  );
}

/** The holder, to point at a block. */
export function useHoveredBlockSetter(): HoveredBlock["set"] {
  return React.useContext(HoveredBlockContext).set;
}

/** The block pointed at, re-rendering when it changes. */
export function useHoveredBlock(): string | null {
  const hovered = React.useContext(HoveredBlockContext);
  return React.useSyncExternalStore(hovered.subscribe, hovered.get, () => null);
}

/** The holder, for the canvas to say which block it offers light text for. */
export function useLightTextWarningSetter(): LightTextWarning["set"] {
  return React.useContext(LightTextWarningContext).set;
}

/** The block offered light text, re-rendering when it changes. */
export function useLightTextWarning(): string | null {
  const warning = React.useContext(LightTextWarningContext);
  return React.useSyncExternalStore(warning.subscribe, warning.get, () => null);
}

/** The holders of what the selected Menu's panel shows open. */
export function useMenuShownHolders(): MenuShown {
  return React.useContext(MenuShownContext);
}

/** One of them, re-rendering when it changes. */
export function useHeld<T>(holder: ValueHolder<T>): T | null {
  return React.useSyncExternalStore(holder.subscribe, holder.get, () => null);
}
