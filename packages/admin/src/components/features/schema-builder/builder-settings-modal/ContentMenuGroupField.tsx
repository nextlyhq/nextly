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

type Props = {
  /** The group's name as shown; undefined for none. */
  value: string | undefined;
  onChange: (next: string | undefined) => void;
};

/** The names of the site's groups, in the menu's order, each once. */
function useSiteGroupNames(): string[] {
  const { data } = useContentMenuGroups();
  const names: string[] = [];
  for (const group of data ?? []) {
    if (group.kind === "group" && !names.includes(group.name)) {
      names.push(group.name);
    }
  }
  return names;
}

export function ContentMenuGroupField({ value, onChange }: Props): JSX.Element {
  const id = useId();
  const names = useSiteGroupNames();
  const [adding, setAdding] = useState(false);
  const newName = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (adding) newName.current?.focus();
  }, [adding]);

  const chosen = value?.trim() ? value : undefined;
  // A group the menu does not list yet (one only this entity names, or one
  // read from the older `sidebarGroup`) stays listed while it is chosen.
  const listed =
    chosen !== undefined && !adding && !names.includes(chosen)
      ? [...names, chosen]
      : names;
  const selected = adding
    ? NEW
    : chosen === undefined
      ? NONE
      : `${GROUP}${chosen}`;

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
            setAdding(true);
            onChange(undefined);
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
          value={value ?? ""}
          onChange={event =>
            onChange(event.target.value === "" ? undefined : event.target.value)
          }
        />
      )}
      <p id={`${id}-help`} className="text-xs text-muted-foreground">
        Collections and Singles with the same group are listed together. Leave
        empty for the default heading.
      </p>
    </div>
  );
}
