/**
 * What the site's text says against removing a variable: a Site text row
 * pointing at it would lose its size, or its colour, on every page once the
 * variable is gone. Read by the variables remove route and by every other
 * write of the site style that drops a variable, so the two refuse with the
 * same words.
 *
 * Its own module because both of those readers import it, and the site
 * style's storage cannot import the routes built on it.
 *
 * @module site-text-uses
 */
import {
  customPropertiesReferenced,
  isPlainRecord,
  isTokenRef,
  resolveTokenPrefix,
  SITE_TEXT_LABELS,
  SITE_TEXT_ROLES,
  siteTextUses,
  tokenCustomProperty,
  usableWordStyles,
  type SiteTextRole,
} from "@nextlyhq/blocks-engine";

/**
 * One reason against a removal, in the shape the removal refusals read.
 * Stated here rather than imported: this module is reached from the browser
 * entries through the site style's storage, and the routes that declare the
 * shape are not.
 */
interface SiteTextReason {
  readonly id: string;
  readonly message: string;
  readonly used: true;
}

/**
 * The Site text rows using a variable, by its identity: pointed at by its
 * identity, or read through `var()` of its custom property under the set's
 * prefix. `section` is a token set, stored or merged, read whether or not
 * anything validated it. The one reading the refusals and the usage count
 * share.
 */
export function siteTextRowsUsing(
  section: unknown
): (id: string) => readonly SiteTextRole[] {
  const read = isPlainRecord(section) ? section : {};
  const siteText = isPlainRecord(read.siteText) ? read.siteText : undefined;
  const uses = siteTextUses(siteText);
  const { prefix } = resolveTokenPrefix(
    typeof read.prefix === "string" ? read.prefix : undefined
  );
  return id => [
    ...new Set([
      ...(uses.get(id) ?? []),
      ...(uses.get(tokenCustomProperty(id, prefix)) ?? []),
    ]),
  ];
}

/**
 * The reasons the site's text gives against removing each variable, naming
 * the rows ("Display is used by Site text: Heading 1."). `section` is the
 * stored token set as the write would leave it, its rows and its prefix,
 * read whether or not anything validated it.
 */
export function siteTextReasons(
  removable: readonly { readonly id: string; readonly name: string }[],
  section: unknown
): SiteTextReason[] {
  return [
    ...rowReasons(removable, siteTextRowsUsing(section)),
    ...wordStyleReasons(removable, section),
  ];
}

/**
 * The site's word styles whose color is a variable, by its identity:
 * pointed at by its identity, or read through `var()` of its custom property
 * under the set's prefix. A word style's color sits beside the site's text,
 * so a removal hears from both, in the same words.
 */
function wordStylesUsing(section: unknown): (id: string) => readonly string[] {
  const read = isPlainRecord(section) ? section : {};
  const styles = usableWordStyles(read.wordStyles);
  const { prefix } = resolveTokenPrefix(
    typeof read.prefix === "string" ? read.prefix : undefined
  );
  return id => {
    const property = tokenCustomProperty(id, prefix);
    // Each custom property a color reads, by the engine's own parser, so a
    // `var()` with a fallback is read as using its property too.
    return styles
      .filter(({ color }) =>
        isTokenRef(color)
          ? color.$token === id
          : typeof color === "string" &&
            (customPropertiesReferenced(color) ?? []).includes(property)
      )
      .map(style => style.name);
  };
}

/**
 * The reasons the site's word styles give against removing each variable,
 * naming them ("Brand is used by Word styles: Accent."): once the variable is
 * gone, the words wearing those styles lose their color on every page.
 */
function wordStyleReasons(
  removable: readonly { readonly id: string; readonly name: string }[],
  section: unknown
): SiteTextReason[] {
  const using = wordStylesUsing(section);
  return removable.flatMap(({ id, name }) => {
    const names = using(id);
    return names.length === 0
      ? []
      : [
          {
            id,
            message: `${name} is used by Word styles: ${names.join(", ")}.`,
            used: true as const,
          },
        ];
  });
}

/**
 * One reason per removable item some rows name, in the words both removals
 * give: the item's name, then the rows, in the order the rows are listed.
 */
function rowReasons(
  removable: readonly { readonly id: string; readonly name: string }[],
  rowsOf: (id: string) => readonly SiteTextRole[]
): SiteTextReason[] {
  return removable.flatMap(({ id, name }) => {
    const roles = rowsOf(id);
    if (roles.length === 0) return [];
    const rows = roles.map(role => SITE_TEXT_LABELS[role]).join(", ");
    return [
      {
        id,
        message: `${name} is used by Site text: ${rows}.`,
        used: true as const,
      },
    ];
  });
}

/**
 * The Site text rows following each text style, by its id: the rows naming it
 * as their `textStyle`, in the order the rows are listed. `section` is a
 * token set, stored or merged, read whether or not anything validated it.
 * The one reading the removal refusals share, so the remove route and a
 * write of the site style that drops a text style name the same rows.
 */
function siteTextRowsFollowing(
  section: unknown
): (id: string) => readonly SiteTextRole[] {
  const read = isPlainRecord(section) ? section : {};
  const rows = isPlainRecord(read.siteText) ? read.siteText : {};
  return id =>
    SITE_TEXT_ROLES.filter(role => {
      const row = Object.hasOwn(rows, role) ? rows[role] : undefined;
      return isPlainRecord(row) && row.textStyle === id;
    });
}

/**
 * The reasons the site's text gives against removing each text style, naming
 * the rows that follow it ("Eyebrow is used by Site text: Heading 1."). A row
 * left following a removed text style would quietly fall back to its own
 * values on every page, so the removal is refused until the author points
 * the row elsewhere.
 */
export function textStyleReasons(
  removable: readonly { readonly id: string; readonly name: string }[],
  section: unknown
): SiteTextReason[] {
  return rowReasons(removable, siteTextRowsFollowing(section));
}
