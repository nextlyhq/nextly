/**
 * The Content menu group a collection or Single is listed under, in its
 * Schema Builder settings: one of the site's groups, a new one, or none for
 * the default heading. It is saved as the definition's `admin.group`, so it
 * travels with the code to every copy of the site.
 */
import { Input, Label } from "@nextlyhq/ui";
import { type JSX, useEffect, useId, useRef, useState } from "react";

import { useContentMenuGroups } from "@admin/hooks/queries/useContentMenu";
import type {
  ContentMenuGroup,
  ContentMenuItem,
} from "@admin/services/collectionApi";

// Option values are prefixed so that no group name, however it is spelled, can
// be read as "none" or "new".
const NONE = "none";
const NEW = "new";
const GROUP = "group:";

/** The two admin settings a saved entity's group is read from. */
type SavedGroupSettings = { group?: unknown; sidebarGroup?: unknown } | null;

/** The slugs that name the Content panel's own sections rather than a group. */
const BUILT_IN_SECTIONS: ReadonlySet<string> = new Set([
  "collections",
  "singles",
]);

/** A setting's text without surrounding spaces, when it says something. */
function said(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  return text === "" ? undefined : text;
}

/** The older `sidebarGroup` slug a saved entity is grouped by, where `group` says nothing. */
function aliasSlug(admin: SavedGroupSettings | undefined): string | undefined {
  if (said(admin?.group) !== undefined) return undefined;
  const slug = said(admin?.sidebarGroup);
  return slug === undefined || BUILT_IN_SECTIONS.has(slug) ? undefined : slug;
}

/**
 * Whether reading a saved entity's group needs the Content menu: only for one
 * grouped by the older `sidebarGroup`, whose shown name the server decides.
 */
export function needsMenuForGroup(
  admin: SavedGroupSettings | undefined
): boolean {
  return aliasSlug(admin) !== undefined;
}

/**
 * The group a saved collection or Single opens its settings with, as the
 * Content menu shows it: `group` as written, else the heading the menu lists
 * it under for its older `sidebarGroup`, else that slug with a capital first
 * letter, as the server names a slug no custom group names.
 */
export function savedContentMenuGroup(
  admin: SavedGroupSettings | undefined,
  item: ContentMenuItem,
  menu: readonly ContentMenuGroup[] | undefined
): string | undefined {
  const group = said(admin?.group);
  if (group !== undefined) return group;
  const slug = aliasSlug(admin);
  if (slug === undefined) return undefined;
  for (const heading of menu ?? []) {
    if (
      heading.kind === "group" &&
      heading.items.some(
        listed => listed.kind === item.kind && listed.slug === item.slug
      )
    ) {
      return heading.name;
    }
  }
  return slug.charAt(0).toUpperCase() + slug.slice(1);
}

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
