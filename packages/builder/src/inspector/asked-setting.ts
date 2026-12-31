"use client";

/**
 * Taking the author to a setting someone asked for from outside the panel,
 * as a page check's item asks for the setting that fixes it: the panel shows
 * the setting's tab, opens its section, clears a search that would hide it,
 * and puts the cursor in its field.
 *
 * Once per ask: the editor counts each ask (`settingAsked.seq`), so a press
 * on the same item again asks again, while the panel drawn again for any
 * other reason moves nothing. The setting's section is read from the
 * settings index, the same answer "Find a setting" uses, so the section
 * opened is the one the row is drawn in.
 *
 * @module asked-setting
 */
import * as React from "react";

import type { SettingAsked } from "../store/editor-asks";

import { withSectionFold } from "./panel-folds";
import { usePanelFolds } from "./panel-folds-context";
import { useFilterState } from "./settings-filter";
import { filtering, type SettingEntry } from "./settings-index";

/**
 * What an item of a list control is told when an ask names it: the event
 * is sent to the element carrying `data-setting-item` with the item's id,
 * inside the setting's row, and the control opens the item. One event for
 * every list control, so none needs a way of its own to be asked.
 */
export const OPEN_ITEM_EVENT = "nx-open-setting-item";

/** How long the field is looked for while its section opens, in ms. */
const LOOK_FOR = 1000;
/** How often it is looked for meanwhile. */
const LOOK_EVERY = 25;

/** The first field in `within`: one to type in, else any control. */
function firstField(within: HTMLElement): HTMLElement | null {
  // A field to type in first, then any control: a bound row's bind button
  // comes before its field.
  return (
    within.querySelector<HTMLElement>(
      "textarea:not([disabled]), input:not([type=hidden]):not([disabled]), [contenteditable=true]"
    ) ??
    within.querySelector<HTMLElement>(
      "button:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex='-1'])"
    )
  );
}

/** The row a setting is drawn in, where it is on screen. */
function rowOf(root: HTMLElement, setting: string): HTMLElement | null {
  const row = [
    ...root.querySelectorAll<HTMLElement>(".nx-setting[data-setting]"),
  ].find(each => (each.dataset.setting ?? "").split(" ").includes(setting));
  if (row === undefined || row.closest("[hidden]") !== null) return null;
  return row;
}

/** The field a setting's row is drawn with, where it is on screen. */
function fieldOf(root: HTMLElement, setting: string): HTMLElement | null {
  const row = rowOf(root, setting);
  return row === null ? null : firstField(row);
}

/** The item of a setting's list an ask names, where it is drawn. */
function itemOf(
  root: HTMLElement,
  setting: string,
  item: string
): HTMLElement | null {
  const row = rowOf(root, setting);
  if (row === null) return null;
  return (
    [...row.querySelectorAll<HTMLElement>("[data-setting-item]")].find(
      each => each.dataset.settingItem === item
    ) ?? null
  );
}

/**
 * Open the item an ask names: its control is sent {@link OPEN_ITEM_EVENT}.
 * Answers where focus was, so a control that moved focus itself as it
 * opened the item (into a picker it opened) is left where it put it.
 */
function openItem(element: HTMLElement): Element | null {
  const before = element.ownerDocument.activeElement;
  element.dispatchEvent(new CustomEvent(OPEN_ITEM_EVENT));
  return before;
}

/**
 * Put the cursor in the setting's field once it is drawn, looking again
 * while its section opens, or only bring it into view where the ask leaves
 * focus where it is; `done` is called either way, and the returned function
 * stops the looking.
 */
function focusWhenDrawn(
  root: React.RefObject<HTMLElement | null>,
  asked: {
    readonly setting: string;
    readonly item?: string | undefined;
    readonly focus?: false | undefined;
  },
  done: () => void
): () => void {
  const { setting, item } = asked;
  let waited = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let opened: { readonly focus: Element | null } | undefined;
  const find = (at: HTMLElement): HTMLElement | null => {
    if (item === undefined) return fieldOf(at, setting);
    const element = itemOf(at, setting, item);
    if (element === null) return null;
    // Opened once; the field is then looked for as the item draws open.
    if (opened === undefined) {
      opened = { focus: openItem(element) };
      return null;
    }
    return firstField(element);
  };
  const look = (): void => {
    // The item's control moved focus as it opened it: left there.
    if (
      opened !== undefined &&
      root.current?.ownerDocument.activeElement !== opened.focus
    ) {
      done();
      return;
    }
    const field = root.current === null ? null : find(root.current);
    if (field !== null) {
      field.scrollIntoView({ block: "nearest" });
      // Shown, and focus left where it is, where the ask says so.
      if (asked.focus !== false) field.focus();
      done();
      return;
    }
    waited += LOOK_EVERY;
    if (waited >= LOOK_FOR) {
      done();
      return;
    }
    timer = setTimeout(look, LOOK_EVERY);
  };
  timer = setTimeout(look, 0);
  return () => clearTimeout(timer);
}

/** What the panel lends the ask. */
export interface AskedSettingHost {
  /** The ask, where there is one. */
  readonly asked: SettingAsked | undefined;
  /** The block the panel shows, or `undefined` while it shows none. */
  readonly nodeId: string | undefined;
  /** Show a tab. */
  readonly choose: (tab: string) => void;
  /** The block's settings, as the settings index lists them. */
  readonly entries: () => readonly SettingEntry[];
  /** The panel, which the setting's field is looked for in. */
  readonly root: React.RefObject<HTMLElement | null>;
}

/** Answer an ask for one of the shown block's settings, once per ask. */
export function useAskedSetting(host: AskedSettingHost): void {
  const { change } = usePanelFolds();
  const filter = useFilterState();
  // Read at the ask rather than tracked: the panel's own changes are no ask.
  const latest = React.useRef({ host, change, filter });
  latest.current = { host, change, filter };
  const answered = React.useRef<number | undefined>(undefined);
  const { asked, nodeId } = host;
  React.useEffect(() => {
    if (asked === undefined || asked.id !== nodeId) return;
    if (asked.seq === answered.current) return;
    const now = latest.current;
    now.host.choose(asked.tab);
    if (filtering(now.filter)) {
      now.filter.setQuery("");
      now.filter.setOnlyChanged(false);
    }
    const entry = now.host
      .entries()
      .find(each => each.tab === asked.tab && each.id === asked.setting);
    if (entry !== undefined && entry.sectionLabel !== "") {
      now.change(folds =>
        withSectionFold(folds, asked.tab, entry.sectionLabel, true)
      );
    }
    // Answered once the field is reached or given up on, not once looked
    // for: an effect run again (React's StrictMode does so at once) stops
    // the looking first, and an ask marked answered then would never be.
    return focusWhenDrawn(now.host.root, asked, () => {
      answered.current = asked.seq;
    });
  }, [asked, nodeId]);
}
