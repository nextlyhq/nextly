/**
 * The Content menu group a collection or Single is listed under, in its
 * Schema Builder settings: one of the site's groups, a new one, or none for
 * the default heading. It is saved as the definition's `admin.group`, so it
 * travels with the code to every copy of the site.
 */
import { Input, Label } from "@nextlyhq/ui";
import { type JSX, useEffect, useId, useRef, useState } from "react";

import { useContentMenuGroups } from "@admin/hooks/queries/useContentMenu";

// Option values are prefixed so that no group name, however it is spelled, can
// be read as "none" or "new".
const NONE = "none";
const NEW = "new";
const GROUP = "group:";

/** A collection or Single as the Content menu's rows answer it. */
type MenuRow = { slug?: unknown; admin?: unknown };

/**
 * The group a saved collection or Single opens its settings with: the one
 * the server resolves for its row in the Content menu's answer (its `group`,
 * else its older `sidebarGroup` by name), which holds every entity the person
 * can read, hidden ones included. The Builder keeps no grouping rules of its
 * own. Where the row can't be read the field opens empty, and a save that
 * leaves it so keeps the definition's grouping as it was.
 */
export function savedContentMenuGroup(
  slug: string,
  rows: readonly MenuRow[] | undefined
): string | undefined {
  const row = rows?.find(each => each.slug === slug);
  const admin = row?.admin as { group?: unknown } | null | undefined;
  return typeof admin?.group === "string" && admin.group !== ""
    ? admin.group
    : undefined;
}

type Props = {
  /** The group's name as shown; undefined for none. */
  value: string | undefined;
  onChange: (next: string | undefined) => void;
};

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

export function ContentMenuGroupField({ value, onChange }: Props): JSX.Element {
  const id = useId();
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

  const chosen = value?.trim() ? value : undefined;
  // The menu's spelling of the chosen group, which it lists with case ignored.
  const listedAs =
    chosen === undefined
      ? undefined
      : names.find(name => groupKey(name) === groupKey(chosen));
  // A group the menu does not list yet (one only this entity names, or one
  // read from the older `sidebarGroup`) stays listed while it is chosen.
  const listed =
    chosen !== undefined && !adding && listedAs === undefined
      ? [...names, chosen]
      : names;
  const selected = adding
    ? NEW
    : chosen === undefined
      ? NONE
      : `${GROUP}${listedAs ?? chosen}`;

  return (
    <div className="space-y-1">
      <Label htmlFor={`${id}-group`}>Content menu group</Label>
      <select
        id={`${id}-group`}
        aria-describedby={`${id}-help`}
        value={selected}
        onChange={event => {
          const next = event.target.value;
          if (next === NEW) {
            before.current = value;
            setTyped("");
            setAdding(true);
            return;
          }
          setAdding(false);
          onChange(next === NONE ? undefined : next.slice(GROUP.length));
        }}
        className="block h-9 w-full min-w-0 rounded-md border border-input bg-background px-3 text-sm text-foreground"
      >
        <option value={NONE}>No group</option>
        {listed.map(name => (
          <option key={name} value={`${GROUP}${name}`}>
            {name}
          </option>
        ))}
        <option value={NEW}>+ New group</option>
      </select>
      {adding && (
        <Input
          ref={newName}
          aria-label="New group name"
          value={typed}
          onChange={event => {
            setTyped(event.target.value);
            onChange(
              event.target.value === "" ? before.current : event.target.value
            );
          }}
        />
      )}
      <p id={`${id}-help`} className="text-xs text-muted-foreground">
        Collections and Singles with the same group are listed together. Leave
        empty for the default heading.
      </p>
    </div>
  );
}
