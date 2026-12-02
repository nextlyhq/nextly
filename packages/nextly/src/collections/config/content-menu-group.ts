/**
 * The Content menu group of a collection or Single: the one heading the
 * admin's Content panel lists it under.
 *
 * `admin.group` is the setting, written as the group is shown ("Blog").
 * `admin.sidebarGroup`, a custom group's slug, is its deprecated alias: read
 * only when `group` is not set, and shown by the name the site's stored
 * custom groups give that slug, else the slug with a capital first letter.
 * Its two built-in values, `"collections"` and `"singles"`, name the panel's
 * own sections, so they place the item under no group. Where both are set,
 * `group` wins.
 *
 * Everything that answers or reports a group asks this module, so the list
 * the admin reads and the note a development start gives never disagree.
 *
 * @module collections/config/content-menu-group
 */

import { noticeDeprecation } from "../../shared/lib/deprecation-notice";

/** A custom group as the site's settings store it: its slug and its shown name. */
export interface NamedCustomGroup {
  slug: string;
  name: string;
}

/** The two admin settings a group is read from, as declared or as stored. */
export interface ContentMenuGroupSettings {
  group?: unknown;
  sidebarGroup?: unknown;
}

/** The slugs that name the Content panel's own sections rather than a group. */
const BUILT_IN_SECTIONS: ReadonlySet<string> = new Set([
  "collections",
  "singles",
]);

/**
 * A setting's text without surrounding spaces, when it says something; a
 * blank or non-string says nothing. Trimmed, so "Blog " and "Blog" are one
 * group rather than two headings that look the same.
 */
function said(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  return text === "" ? undefined : text;
}

/**
 * The custom groups a stored value holds, keeping only well-formed entries
 * (a slug and a name, both text). The stored value is JSON read back from
 * the site's settings, so an entry another writer left malformed is skipped
 * rather than failing every list that names a group.
 */
export function namedCustomGroups(stored: unknown): NamedCustomGroup[] {
  if (!Array.isArray(stored)) return [];
  return stored.flatMap((entry: unknown) => {
    if (typeof entry !== "object" || entry === null) return [];
    const { slug, name } = entry as { slug?: unknown; name?: unknown };
    return typeof slug === "string" && typeof name === "string"
      ? [{ slug, name }]
      : [];
  });
}

/**
 * The group a `sidebarGroup` slug is read as: the name the site's custom
 * groups give it, else the slug with a capital first letter, as the panel has
 * always shown it. A built-in section, or nothing set, is no group.
 */
function aliasGroupName(
  sidebarGroup: unknown,
  customGroups: readonly NamedCustomGroup[]
): string | undefined {
  const slug = said(sidebarGroup);
  if (slug === undefined || BUILT_IN_SECTIONS.has(slug)) return undefined;
  const named = said(customGroups.find(group => group.slug === slug)?.name);
  return named ?? slug.charAt(0).toUpperCase() + slug.slice(1);
}

/**
 * The Content menu group an item is listed under, as shown, or `undefined`
 * for none: `group` when it is set, else the `sidebarGroup` alias's name.
 */
export function resolveContentMenuGroup(
  admin: ContentMenuGroupSettings | undefined,
  customGroups: readonly NamedCustomGroup[]
): string | undefined {
  return (
    said(admin?.group) ?? aliasGroupName(admin?.sidebarGroup, customGroups)
  );
}

/**
 * Whether naming an item's group needs the site's custom groups: only when
 * `group` says nothing and its `sidebarGroup` alias names a custom group.
 * Where `group` is set it wins, so reading the names would be wasted work.
 */
export function needsCustomGroupNames(
  admin: ContentMenuGroupSettings | undefined
): boolean {
  if (said(admin?.group) !== undefined) return false;
  const slug = said(admin?.sidebarGroup);
  return slug !== undefined && !BUILT_IN_SECTIONS.has(slug);
}

/** A collection or Single declared in code, as the start-up note names it. */
export interface DeclaredGroupOwner {
  kind: "collection" | "single";
  slug: string;
  admin?: ContentMenuGroupSettings;
}

/** How a note names an item: `collection "posts"`, `Single "header"`. */
function nameOf(owner: DeclaredGroupOwner): string {
  return `${owner.kind === "collection" ? "collection" : "Single"} "${owner.slug}"`;
}

/**
 * What a development start says about the declared groups:
 *
 * - one note, when anything sets `sidebarGroup`, that it is deprecated in
 *   favor of `group`, naming each item still using it;
 * - one note per item that sets both to different groups, naming the item
 *   and the group it is listed under (`group`'s).
 *
 * Nothing when every item uses `group` alone or no group at all. Two settings
 * that name the same group ("Blog" and a slug the site names "Blog") are not
 * a conflict.
 */
export function contentMenuGroupNotes(
  owners: readonly DeclaredGroupOwner[],
  customGroups: readonly NamedCustomGroup[]
): string[] {
  const aliased = owners.filter(
    owner => said(owner.admin?.sidebarGroup) !== undefined
  );
  if (aliased.length === 0) return [];
  const notes = [
    `admin.sidebarGroup is deprecated in favor of admin.group, the group's name as shown ` +
      `(admin: { group: "Blog" }). It is still read as the Content menu group for ` +
      `${aliased.map(nameOf).join(", ")}.`,
  ];
  for (const owner of aliased) {
    const group = said(owner.admin?.group);
    if (group === undefined) continue;
    const alias = aliasGroupName(owner.admin?.sidebarGroup, customGroups);
    // The Content menu groups by name with case ignored, so two settings
    // that differ only in case name one group and are no conflict.
    if (alias === undefined || alias.toLowerCase() === group.toLowerCase()) {
      continue;
    }
    notes.push(
      `The ${nameOf(owner)} sets admin.group "${group}" and admin.sidebarGroup ` +
        `"${String(owner.admin?.sidebarGroup)}", which name different groups. ` +
        `It is listed under "${group}"; remove sidebarGroup to silence this.`
    );
  }
  return notes;
}

/** The collections and Singles a site's code declares, as the start reads them. */
export interface DeclaredEntities {
  collections?: readonly { slug: string; admin?: ContentMenuGroupSettings }[];
  singles?: readonly { slug: string; admin?: ContentMenuGroupSettings }[];
}

/**
 * Says the notes for the declared groups (`contentMenuGroupNotes`), each
 * through `warn`, at a development start only: a production start and a test
 * run say nothing. Each note is a deprecation notice of its own
 * (`noticeDeprecation`), so it is said once per process even where `next dev`
 * starts once per module graph, and a note whose words change, such as a
 * longer list of items, is said again. The site's custom groups are read only
 * when something still sets `sidebarGroup`, the one case whose notes need
 * their names.
 */
export async function warnAboutContentMenuGroups(
  declared: DeclaredEntities,
  readCustomGroups: () => Promise<readonly NamedCustomGroup[]>,
  warn: (message: string) => void,
  environment: string | undefined = process.env.NODE_ENV
): Promise<void> {
  if (environment !== "development") return;
  const owners: DeclaredGroupOwner[] = [
    ...(declared.collections ?? []).map(({ slug, admin }) => ({
      kind: "collection" as const,
      slug,
      admin,
    })),
    ...(declared.singles ?? []).map(({ slug, admin }) => ({
      kind: "single" as const,
      slug,
      admin,
    })),
  ];
  if (!owners.some(owner => said(owner.admin?.sidebarGroup) !== undefined)) {
    return;
  }
  for (const note of contentMenuGroupNotes(owners, await readCustomGroups())) {
    // The note's own words are what it is said once for.
    noticeDeprecation(
      { surface: note, replacement: "admin.group", message: note },
      warn
    );
  }
}
