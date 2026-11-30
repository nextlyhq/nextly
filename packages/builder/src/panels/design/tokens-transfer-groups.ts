/**
 * Where an import's colors land among the site's color groups: whether a
 * file is this site's own kind of file, whose colors land as they always
 * did, and a file's group matched to the site's group of the same name
 * however its capitals are written.
 *
 * @module tokens-transfer-groups
 */
import {
  isPlainRecord,
  NEXTLY_EXTENSION,
  type SiteToken,
} from "@nextlyhq/blocks-engine";

/** How deep a file is looked through for this site's own data. */
const MAX_DEPTH = 32;

/**
 * Whether a file carries this site's own data anywhere: a file a Nextly site
 * exported. Such a file states a color's group where it has one, and a color
 * with none lands after the color before it, as it always has, so the
 * import asks nothing about it. Looked through to a bounded depth, since the
 * file comes from outside.
 */
export function holdsOwnData(document: unknown): boolean {
  const stack: { node: unknown; depth: number }[] = [
    { node: document, depth: 0 },
  ];
  while (stack.length > 0) {
    const { node, depth } = stack.pop() ?? { node: undefined, depth: 0 };
    if (!isPlainRecord(node) || depth > MAX_DEPTH) continue;
    const extensions = node.$extensions;
    if (isPlainRecord(extensions) && NEXTLY_EXTENSION in extensions) {
      return true;
    }
    for (const child of Object.values(node)) {
      stack.push({ node: child, depth: depth + 1 });
    }
  }
  return false;
}

/**
 * A color with its group spelled as the site spells it, where the site has
 * a group of that name in other capitals: "brand" from a file joins the
 * site's "Brand" rather than making a second group beside it.
 */
export function inSiteGroup(
  token: SiteToken,
  groups: readonly string[]
): SiteToken {
  const group = token.group;
  if (token.kind !== "color" || group === undefined) return token;
  const same = groups.find(
    name => name !== group && name.toLowerCase() === group.toLowerCase()
  );
  return same === undefined ? token : { ...token, group: same };
}
