/**
 * What the Content menu group field shows and does, kept apart from the
 * component so it only renders: the site's groups to offer, the option
 * selected, and what choosing an option or typing a new name saves.
 */
import { type RefObject, useEffect, useRef, useState } from "react";

import { useContentMenuGroups } from "@admin/hooks/queries/useContentMenu";

// Option values are prefixed so that no group name, however it is spelled, can
// be read as "none" or "new".
export const NONE = "none";
export const NEW = "new";
export const GROUP = "group:";

/** One group name as the Content menu keys it: with case ignored. */
const groupKey = (name: string) => name.toLowerCase();

/** The names of the site's groups, in the menu's order, each once. */
function useSiteGroupNames(): string[] {
  const { data } = useContentMenuGroups();
  const names: string[] = [];
  for (const group of data ?? []) {
    if (
      group.kind === "group" &&
      !names.some(name => groupKey(name) === groupKey(group.name))
    ) {
      names.push(group.name);
    }
  }
  return names;
}

/** The option a chosen group selects: none, or the group as the menu spells it. */
function selectedOption(
  chosen: string | undefined,
  listedAs: string | undefined
): string {
  if (chosen === undefined) return NONE;
  return `${GROUP}${listedAs ?? chosen}`;
}

/**
 * The groups the field offers and the option it selects. The menu lists
 * groups with case ignored, so a chosen group is matched to the menu's
 * spelling; a group the menu does not list yet (one only this entity names,
 * or one read from the older `sidebarGroup`) stays offered while it is chosen.
 */
export function groupFieldOptions(
  names: readonly string[],
  value: string | undefined,
  adding: boolean
): { listed: readonly string[]; selected: string } {
  const chosen = value?.trim() ? value : undefined;
  const listedAs =
    chosen === undefined
      ? undefined
      : names.find(name => groupKey(name) === groupKey(chosen));
  if (adding) return { listed: names, selected: NEW };
  const listed =
    chosen !== undefined && listedAs === undefined ? [...names, chosen] : names;
  return { listed, selected: selectedOption(chosen, listedAs) };
}

export type ContentMenuGroupFieldState = {
  listed: readonly string[];
  selected: string;
  adding: boolean;
  typed: string;
  newName: RefObject<HTMLInputElement | null>;
  choose: (option: string) => void;
  typeName: (name: string) => void;
};

export function useContentMenuGroupField(
  value: string | undefined,
  onChange: (next: string | undefined) => void
): ContentMenuGroupFieldState {
  const names = useSiteGroupNames();
  const [adding, setAdding] = useState(false);
  // The name being typed for a new group, and the group chosen before it: an
  // empty name changes nothing, so the field never drops a group nobody
  // replaced.
  const [typed, setTyped] = useState("");
  const before = useRef<string | undefined>(undefined);
  const newName = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (adding) newName.current?.focus();
  }, [adding]);

  const choose = (option: string) => {
    if (option === NEW) {
      before.current = value;
      setTyped("");
      setAdding(true);
      return;
    }
    setAdding(false);
    onChange(option === NONE ? undefined : option.slice(GROUP.length));
  };

  const typeName = (name: string) => {
    setTyped(name);
    onChange(name === "" ? before.current : name);
  };

  return {
    ...groupFieldOptions(names, value, adding),
    adding,
    typed,
    newName,
    choose,
    typeName,
  };
}
