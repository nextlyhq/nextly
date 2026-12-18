/**
 * The docs pages a reader can reach from the docs menu, read from the `meta.json` files the way
 * fumadocs builds its page tree.
 *
 * nextlyhq.com renders `docs/` with fumadocs: `loader()` builds the menu from these files and
 * `/llms-full.txt` walks it with `flattenTree`, refusing the whole build when a page is missing
 * from the walk. So a page the menu does not reach is not a warning there, it is a failed deploy.
 * This reads the menu from the root down, as that builder does, so `check-docs-claims` reports
 * the page here, before the site ever builds it.
 *
 * It follows fumadocs 16's page-tree builder (`createPageTreeBuilder` in fumadocs-core) rule by
 * rule, because a simpler reading passes pages the site refuses: a page listed in its own
 * folder's `meta.json` is still unreachable when no folder above it names that folder. The rules
 * it keeps, each as the builder applies them:
 *
 * - A folder's `pages` lists what it shows, in order. Without `pages`, or without a `meta.json`,
 *   the folder shows everything in it.
 * - `"..."` and `"z...a"` stand for every file and folder the list does not name otherwise.
 * - `"!name"` leaves a file or folder out of the rest; `"...name"` puts a folder's own items in
 *   place of the folder.
 * - Separators (`"---Title---"`) and links (`"[Text](url)"`) are menu entries, not pages.
 * - A folder's `index` page is its own entry even when `pages` does not name it, unless the
 *   folder is a root (`root: true`, or the top folder) or its list leaves `index` out with `!`.
 *   `pagesIndex` names another page for that place; on the top folder that place is outside
 *   the walk, so such a page is reached only where a list names it.
 *
 * Not kept: the builder's ordering and which folder owns a page named by two. Neither changes
 * whether a page is reached, which is all this answers.
 *
 * @module scripts/docs-menu
 */

const REST = "...";
const REST_REVERSED = "z...a";
const SEPARATOR = /^---(?:\[[^\]]+])?.+---$|^---$/;
const LINK = /^(?:external:)?(?:\[[^\]]+])?\[[^\]]+]\([^)]+\)$/;

/** `a/b` joined with `c`, `./c` and `../c` resolved, as fumadocs joins a folder and an item. */
function joinPath(folder, item) {
  const parts = folder === "" ? [] : folder.split("/");
  for (const part of item.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") parts.pop();
    else parts.push(part);
  }
  return parts.join("/");
}

/** Each folder's direct pages and subfolders, by path inside `docs/`; the top folder is `""`. */
function folderEntries(pages, metas) {
  const entries = new Map([["", new Set()]]);
  for (const page of pages) {
    const parts = page.split("/");
    for (let depth = 0; depth < parts.length; depth++) {
      const parent = parts.slice(0, depth).join("/");
      if (!entries.has(parent)) entries.set(parent, new Set());
      entries.get(parent).add(parts.slice(0, depth + 1).join("/"));
    }
  }
  for (const folder of metas.keys()) {
    if (!entries.has(folder)) entries.set(folder, new Set());
  }
  return entries;
}

/** The page that takes a folder's own entry, or undefined. */
function indexPageOf(folder, metadata, isRoot, pageSet) {
  let named;
  if (typeof metadata.pagesIndex === "string") named = joinPath(folder, metadata.pagesIndex);
  else if (!isRoot) named = joinPath(folder, "index");
  return named !== undefined && pageSet.has(named) ? named : undefined;
}

/** What one entry of a `pages` list is, and the name it carries. */
function classify(item) {
  if (item === REST || item === REST_REVERSED) return { kind: "rest", name: "" };
  if (SEPARATOR.test(item) || LINK.test(item)) return { kind: "menu", name: "" };
  if (item.startsWith("!")) return { kind: "exclude", name: item.slice(1) };
  if (item.startsWith(REST)) return { kind: "extract", name: item.slice(REST.length) };
  return { kind: "name", name: item };
}

/** A folder's parsed `meta.json` as an object, or an empty one. */
const metadataOf = meta => (meta && typeof meta === "object" ? meta : {});

/**
 * The pages the menu reaches.
 *
 * @param {{ pages: string[], metas: Map<string, unknown> }} tree
 *   `pages`: every page, as its path inside `docs/` without the extension (`cli/login`,
 *   `getting-started/index`). `metas`: each folder's parsed `meta.json`, keyed by the folder's
 *   path inside `docs/` (`""` for the top folder).
 * @returns {Set<string>} the reached pages, spelled as in `pages`
 */
export function reachableDocsPages({ pages, metas }) {
  const pageSet = new Set(pages);
  const entries = folderEntries(pages, metas);
  const reached = new Set();
  const built = new Set();

  const buildPage = page => {
    if (!pageSet.has(page)) return false;
    reached.add(page);
    return true;
  };
  const buildItem = item => {
    if (!buildPage(item)) buildFolder(item);
  };

  // What each kind of list entry does, and the path it takes out of the folder's rest. "rest"
  // asks for the rest; "...name" puts a folder's items in its place, so the folder itself is
  // not left over; "!name" only takes the name out of the rest.
  const take = {
    rest: () => REST,
    menu: () => undefined,
    exclude: path => path,
    extract: path => (buildFolder(path) ? path : undefined),
    name: path => (buildFolder(path) || buildPage(path) ? path : undefined),
  };

  /** Applies a folder's `pages` list: what it took out of the rest, and whether it asks for it. */
  function applyList(folder, list) {
    const excluded = new Set();
    let restAsked = false;
    for (const item of list) {
      const { kind, name } = classify(String(item));
      const taken = take[kind](joinPath(folder, name));
      if (taken === REST) restAsked = true;
      else if (taken !== undefined) excluded.add(taken);
    }
    return { excluded, restAsked };
  }

  /** A folder's reached pages, building it once. Returns false when there is no such folder. */
  function buildFolder(folder, isTop = false) {
    if (!entries.has(folder)) return false;
    if (built.has(folder)) return true;
    built.add(folder);
    const metadata = metadataOf(metas.get(folder));
    const indexPage = indexPageOf(folder, metadata, metadata.root ?? isTop, pageSet);
    // Without a list, everything in the folder, as if the list were the rest alone.
    const { excluded, restAsked } = Array.isArray(metadata.pages)
      ? applyList(folder, metadata.pages)
      : { excluded: new Set(), restAsked: true };
    // The index page keeps its own place, and so stays out of the rest, unless the list names
    // it: listed, it is an ordinary entry; left out with "!", it is in neither. The menu is
    // walked from the top folder's children, so the top folder's own index page, which
    // `pagesIndex` alone can give it, is not in the walk.
    if (indexPage && !excluded.has(indexPage)) {
      if (!isTop) reached.add(indexPage);
      excluded.add(indexPage);
    }
    if (restAsked) for (const item of entries.get(folder)) if (!excluded.has(item)) buildItem(item);
    return true;
  }

  buildFolder("", true);
  return reached;
}
