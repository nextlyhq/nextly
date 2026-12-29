/**
 * Where links and documented routes point.
 *
 * The repository links and the refs they name, read from the remote in one
 * call or probed in this clone; every destination a page holds, read off its
 * syntax tree, and how a finding words it; the docs pages reachable from the
 * menu; the `/docs/...` links that must resolve to a page; and the plugin
 * route mount the docs must match. Part of `scripts/check-docs-claims.mjs`,
 * which re-exports it.
 */

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { basename, extname, join } from "node:path";

import { compile } from "@mdx-js/mdx";

import { splitFrontmatter } from "../check-docs-compile.mjs";
import { reachableDocsPages } from "../docs-menu.mjs";

import { sourceComments } from "./key-prefix.mjs";

/**
 * Captures everything after `blob|tree|raw`, because the ref is not one segment. A branch may
 * contain slashes (`feature/docs-refresh`), and git accepts it: `git check-ref-format --branch
 * feature/docs-refresh` exits 0. Splitting on the first slash would read the ref as `feature`
 * and report a live branch as dead, which is the failure mode this whole check exists to avoid.
 */
export const REPO_LINK = /github\.com\/nextlyhq\/nextly\/(?:blob|tree|raw)\/([^\s)\]"'`]+)/g;

export const HEX_REF = /^[0-9a-f]{7,40}$/i;

/** The syntax-tree nodes that carry a destination: a link, an image, a reference definition. */
const DESTINATION_NODES = new Set(["link", "image", "definition"]);

/**
 * The JSX a page may write a destination into: an `<img>` is an image and an `<a>` a link,
 * each by the attribute that carries it. Only a literal string is read; an expression is a
 * value the page computes, which a scan of the source cannot know.
 */
const JSX_DESTINATIONS = new Map([
  ["img", ["src", "image"]],
  ["a", ["href", "link"]],
]);

const JSX_NODES = new Set(["mdxJsxFlowElement", "mdxJsxTextElement"]);

/** The destination a JSX element carries, as `{ url, type }`, or `null`. */
function jsxDestination(node) {
  const carried = JSX_NODES.has(node.type) ? JSX_DESTINATIONS.get(node.name) : undefined;
  if (!carried) return null;
  const [attribute, type] = carried;
  const found = (node.attributes ?? []).find(
    candidate => candidate.type === "mdxJsxAttribute" && candidate.name === attribute
  );
  return typeof found?.value === "string" ? { url: found.value, type } : null;
}

function hasDestination(node) {
  return DESTINATION_NODES.has(node.type) || jsxDestination(node) !== null;
}

/**
 * What a destination is, for the wording and the rule it is held to.
 *
 * A definition carries no kind of its own: `[pic]: diagram.png` is an image when
 * `![d][pic]` uses it and a link when `[d][pic]` does. Read as an image whenever an
 * image reference uses it, since that is the reading under which a relative
 * destination is broken.
 */
function destinationKind(node, imageIds) {
  if (node.type === "definition" && imageIds.has(node.identifier)) return "image";
  return node.type;
}

/** The identifiers every image reference in a tree uses. */
function imageReferenceIds(nodes) {
  return new Set(
    nodes.filter(node => node.type === "imageReference").map(node => node.identifier)
  );
}

/** Every node under one, itself included, in document order. */
function nodesOf(node) {
  return [node, ...(node.children ?? []).flatMap(nodesOf)];
}

/**
 * Every destination a file holds, read off its syntax tree, with the node that holds it.
 *
 * Read off the tree rather than matched in the text, because the text has no end of
 * spellings: `[x](../y.mdx "title")`, `[x](<../y.mdx>)`, a bare `[x](y.mdx)`, and a
 * reference definition `[x]: ../y.mdx` are four the patterns this replaced had learned one
 * at a time, and a fenced sample, an inline code span and an MDX comment were three places
 * the same patterns had to be taught not to look. A `link` node is a rendered link and a
 * `code` node is not, by construction. An `image` is a destination too: the patterns saw
 * `![d](./x.png)` only because it shares `](` with a link, and the tree names it outright.
 * So is an `<img src>` or an `<a href>` written as JSX, which compiles and renders
 * whatever its attribute says; a literal one is read, an expression is left to the page.
 *
 * Frontmatter is taken off first, the way the site's loader takes it off, or the compiler
 * would read the YAML as Markdown. A block that is not YAML is left in and read as
 * Markdown instead, a rule and a paragraph, so the links after it are still read: the
 * compile check reports a docs page's frontmatter, but a README is not a docs page and
 * this is the only check that reads its links. A page the compiler cannot parse yields no
 * destinations; the compile check reports that one.
 */
async function linkDestinations(text, mdx) {
  const links = [];
  const collect = skipped => () => tree => {
    const nodes = nodesOf(tree);
    const imageIds = imageReferenceIds(nodes);
    for (const node of nodes.filter(hasDestination)) {
      const jsx = jsxDestination(node);
      links.push({
        url: jsx ? jsx.url : node.url,
        type: jsx ? jsx.type : destinationKind(node, imageIds),
        line: (node.position?.start.line ?? 0) + skipped,
      });
    }
  };
  const { body, skipped } = frontmatterOrMarkdown(text);
  try {
    await compile(body, { format: mdx ? "mdx" : "md", remarkPlugins: [collect(skipped)] });
  } catch (error) {
    // A parse failure is the compiler's, carries its position, and is the
    // compile check's to report. Anything else is this scan's own failure, and
    // read as "no destinations" it would pass every link on the page.
    if (!isParseFailure(error)) throw error;
    return [];
  }
  return links;
}

/**
 * Whether a compile error is the parser refusing the page, as against a fault in a plugin.
 * The parser's message carries the position and a `reason`, which is what the compile
 * check reports; its `name` is the position, so it is not the thing to test.
 */
function isParseFailure(error) {
  return typeof error?.reason === "string" && "line" in error;
}

/** The text with its frontmatter taken off, or the whole text when the block is not YAML. */
function frontmatterOrMarkdown(text) {
  try {
    return splitFrontmatter(text);
  } catch {
    return { body: text, skipped: 0 };
  }
}

/**
 * How a finding names a destination, by the node that carries it: what the page does with
 * it, and what the site needs instead. A page is linked by its URL and source by its
 * GitHub URL; an image has nothing served beside the page, so any relative one is a path.
 */
const DESTINATION_WORDING = {
  link: {
    verb: "links to",
    remedy: "a page is linked by its URL, /docs/..., and source by its GitHub URL",
    relativeIsPath: url => /^\.\.?\//.test(url) || /\.mdx?(?:[#?]|$)/i.test(url),
    // A docs URL is right when a page answers there.
    docsUrlFinding: resolves => (resolves ? null : "which is not a docs page"),
    // Nothing under /docs is an image, whatever answers there.
  },
  image: {
    verb: "embeds",
    remedy: "the site serves no file beside a page, so an image is embedded by its URL",
    relativeIsPath: () => true,
    docsUrlFinding: () => "which is where pages are served, not files",
  },
};

/** The wording for a destination's node; a definition reads as the link it defines. */
function wordingFor(type) {
  return DESTINATION_WORDING[type] ?? DESTINATION_WORDING.link;
}

/**
 * The documentation route: its root, or anything under it.
 *
 * The boundary matters because the two wordings disagree about the root. A
 * LINK to `/docs` is right, and `resolves` says so. An IMAGE there is wrong
 * whatever answers, and a prefix test for `/docs/` never asked about the root
 * at all, so `<img src="/docs">` was accepted by a rule that refuses
 * `/docs/anything`. `/docsomething` is a different route and is not this one.
 */
const isDocsRoute = url => /^\/docs(?:[/#?]|$)/.test(url);

/** A destination written as a path from the file rather than as a URL. */
function isFilePath(url, type) {
  if (/^(?:[a-z][a-z0-9+.-]*:|\/|#)/i.test(url)) return false;
  return wordingFor(type).relativeIsPath(url);
}

/**
 * Split a link's tail into the ref and the path under it.
 *
 * The ref boundary is not derivable from the string, so it is resolved against the refs the
 * remote actually has: the longest leading run of segments that names a real ref wins. A ref
 * shaped like a commit is handed back for object lookup instead.
 */
export function splitRefAndPath(tail, remoteRefs) {
  const segments = tail.split("/").filter(Boolean);
  if (segments.length === 0) return null;

  if (remoteRefs) {
    for (let take = Math.min(segments.length, 8); take >= 1; take--) {
      const candidate = segments.slice(0, take).join("/");
      if (remoteRefs.has(candidate)) {
        return { ref: candidate, resolved: true };
      }
    }
  }
  // Nothing matched. A single segment shaped like a commit is a pinned link, judged separately;
  // otherwise report the longest plausible ref rather than the first segment, so the message
  // names what was actually looked for.
  return { ref: segments[0], resolved: false };
}

/**
 * Every ref the remote has, read in one call.
 *
 * `git ls-remote` rather than `rev-parse`, because CI clones shallow: a ref that exists is
 * absent from a depth-1 local clone, and a check that goes red on a correct tree teaches people
 * to wave reds through. One call rather than one per link, because the longest-prefix match in
 * `splitRefAndPath` needs the whole set to decide where a ref ends.
 *
 * Returns null — not an empty set — when the remote cannot be reached, so "I could not tell"
 * never masquerades as "it does not exist".
 */
export function listRemoteRefs(repoRoot) {
  try {
    const out = execFileSync("git", ["ls-remote", "--heads", "--tags", "origin"], {
      cwd: repoRoot,
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    const refs = new Set();
    for (const line of out.split("\n")) {
      const name = line.split("\t")[1];
      if (!name) continue;
      refs.add(name.replace(/^refs\/(heads|tags)\//, "").replace(/\^\{\}$/, ""));
    }
    return refs.size > 0 ? refs : null;
  } catch {
    return null;
  }
}

/**
 * Whether a commit-shaped ref names an object this clone holds.
 *
 * A shallow clone genuinely cannot answer this, and `ls-remote` cannot be asked about an
 * arbitrary sha. So a miss is reported as unverifiable rather than dead: the alternative,
 * accepting every hex string, made pinned links a blind spot in the one check meant to cover
 * them.
 */
export function makeCommitProbe(repoRoot) {
  const cache = new Map();
  return sha => {
    if (cache.has(sha)) return cache.get(sha);
    let present;
    try {
      execFileSync("git", ["cat-file", "-e", `${sha}^{commit}`], {
        cwd: repoRoot,
        stdio: ["ignore", "ignore", "ignore"],
      });
      present = true;
    } catch {
      present = false;
    }
    cache.set(sha, present);
    return present;
  };
}

/**
 * Every docs page is reachable from the docs menu, read from the root `meta.json` down the way
 * nextly-site's fumadocs builds it (`scripts/docs-menu.mjs`). The site's `/llms-full.txt` build
 * refuses any page that menu does not reach, so an unreachable page fails every site build; a
 * page listed in its own folder's `meta.json` is still unreachable when no folder above names
 * that folder.
 */
export function metaReachability(repoRoot, tracked, findings) {
  const pages = [];
  const metas = new Map();
  for (const rel of tracked) {
    const [top, ...rest] = rel.split("/");
    if (top !== "docs" || rest.length === 0) continue;
    if (basename(rel) === "meta.json") {
      // Navigation files are consulted only when git tracks them: an untracked meta.json in a
      // working tree would change the menu locally and be absent from the clone the site builds.
      try {
        const folder = rest.slice(0, -1).join("/");
        metas.set(folder, JSON.parse(readFileSync(join(repoRoot, rel), "utf-8")));
      } catch (error) {
        // Unreadable navigation metadata is a deploy failure waiting to happen: the docs site
        // parses this file to build its sidebar. Skipping it would report success on a tree that
        // cannot render.
        findings.push({
          check: "unreadable-meta",
          file: rel,
          line: null,
          message: `cannot be parsed, so the docs navigation cannot be built: ${error.message}`,
        });
      }
    } else if (extname(rel) === ".mdx") {
      pages.push(rest.join("/").slice(0, -".mdx".length));
    }
  }
  const reached = reachableDocsPages({ pages, metas });
  for (const page of pages) {
    if (reached.has(page)) continue;
    findings.push({
      check: "meta-reachable",
      file: `docs/${page}.mdx`,
      line: null,
      message:
        "not reachable from the docs menu: list it, and every folder above it, in the meta.json " +
        "files on its path from docs/meta.json; nextly-site's build fails on an unreachable page",
    });
  }
}

/**
 * Every `/docs/...` link resolves to a page that exists.
 *
 * Cross-links are how a reader moves between capabilities, and a moved or renamed page
 * breaks them silently: the build still succeeds and the sidebar still renders, so nothing
 * reports it until a reader hits a 404. The set of pages is derived from the same tracked
 * list everything else here reads, so a link to a page that exists only locally fails too.
 */
/**
 * Where a plugin route actually answers, checked against the scaffold rather
 * than against a convention someone remembered.
 *
 * 🔴 Four documentation pages named `/api/plugins/<name>` because a comment in
 * `route-path.ts` called that the convention. The base template mounts the
 * dynamic handler under `/admin/api`, and `/api` carries only `health` and
 * `media` with no catch-all, so every one of those URLs answers 404 in a
 * generated project. It is the first thing a plugin author hits.
 *
 * Everything this compares against is DERIVED on each run: the namespace
 * segment from its one declaration, and the mount from where the base template
 * keeps its catch-all route. `create-nextly-app` writes the same route into an
 * existing app from its own generator, and its test `admin-api-mount.test.ts`
 * runs that generator and holds the file it writes to the template's, so the
 * two cannot disagree. The generator's source is not read here: how it spells
 * the path changes with the code, and only where the file lands matters.
 *
 * Comments in published source are read too. The wrong claim started in a
 * `@public` JSDoc, so a guard that watched only Markdown would leave the
 * original mistake free to come back and take the pages with it. Code is
 * blanked first: integration tests address the dispatcher directly at an
 * arbitrary prefix, which is theirs to choose and not a claim about anything.
 */
const NAMESPACE_DECLARATION =
  /export const PLUGIN_NAMESPACE_SEGMENT\s*=\s*"([^"]+)"/;

const NAMESPACE_SOURCE = "packages/nextly/src/plugins/routes/route-path.ts";

const TEMPLATE_APP_DIR = "templates/base/src/app/";

const TEMPLATE_CATCH_ALL = "/[[...params]]/route.ts";

/** The mount the base template hard-codes by where its route file sits. */
function templateMount(repoRoot, tracked, refuse) {
  const candidates = tracked
    .filter(
      rel => rel.startsWith(TEMPLATE_APP_DIR) && rel.endsWith(TEMPLATE_CATCH_ALL)
    )
    .filter(rel => {
      try {
        return /createDynamicHandlers/.test(
          readFileSync(join(repoRoot, rel), "utf-8")
        );
      } catch {
        return false;
      }
    });
  if (candidates.length !== 1) {
    refuse(
      TEMPLATE_APP_DIR,
      `expected exactly one scaffolded createDynamicHandlers route to read the mount from, found ${String(candidates.length)}`
    );
    return null;
  }
  return `/${candidates[0].slice(
    TEMPLATE_APP_DIR.length,
    candidates[0].length - TEMPLATE_CATCH_ALL.length
  )}`;
}

export function pluginRouteMount(repoRoot, tracked, findings, isExempt) {
  const refuse = (file, message) => {
    findings.push({
      check: "plugin-route-mount-unreadable",
      file,
      line: null,
      message,
    });
  };

  // Fails closed on every input. Checking the docs against a mount this could
  // not establish would report "no findings" for a question it never asked.
  const fromTemplate = templateMount(repoRoot, tracked, refuse);
  if (fromTemplate === null) return;

  let namespace;
  try {
    const declared = NAMESPACE_DECLARATION.exec(
      readFileSync(join(repoRoot, NAMESPACE_SOURCE), "utf-8")
    );
    if (declared === null) {
      refuse(
        NAMESPACE_SOURCE,
        "PLUGIN_NAMESPACE_SEGMENT is not declared where this check reads it"
      );
      return;
    }
    namespace = declared[1];
  } catch {
    refuse(
      NAMESPACE_SOURCE,
      "could not be read, so the documented plugin route path has nothing to be checked against"
    );
    return;
  }

  const mount = fromTemplate;
  const expected = `${mount}/${namespace}/`;
  // Built from the two derived values, so renaming either reports the pages
  // that now disagree rather than quietly matching nothing.
  const tail = mount.slice(mount.lastIndexOf("/") + 1);
  const escape = value => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const mountedPath = new RegExp(
    `((?:\\/[A-Za-z0-9_-]+)*\\/${escape(tail)})\\/${escape(namespace)}\\/`,
    "g"
  );

  // Counted, because everything above is a search for a WRONG shape and a
  // search finds nothing in two different situations. Renaming the namespace
  // makes every correct reference stop matching and every stale one invisible,
  // so the run goes green by having asked about nothing at all. At least one
  // reference has to be found saying the right thing.
  let correct = 0;

  const isDoc = rel =>
    (rel.startsWith("docs/") || rel.endsWith("/README.md")) &&
    (rel.endsWith(".mdx") || rel.endsWith(".md")) &&
    basename(rel) !== "CHANGELOG.md";
  const isSource = rel =>
    rel.startsWith("packages/") &&
    /\.(ts|tsx|mjs)$/.test(rel) &&
    !rel.includes("/dist/");

  for (const rel of tracked) {
    const doc = isDoc(rel);
    if (!doc && !isSource(rel)) continue;
    let text;
    try {
      text = readFileSync(join(repoRoot, rel), "utf-8");
    } catch {
      continue;
    }
    // Source is read as its comments alone. A test that calls the dispatcher at
    // some prefix of its own is not claiming anything about where a route
    // answers, and `sourceComments` keeps the line numbers a reader needs.
    const lines = (doc ? text : sourceComments(text)).split("\n");
    for (let i = 0; i < lines.length; i++) {
      mountedPath.lastIndex = 0;
      let match;
      while ((match = mountedPath.exec(lines[i])) !== null) {
        const found = `${match[1]}/${namespace}/`;
        if (found === expected) {
          correct += 1;
          continue;
        }
        // A page teaching that the OLD address 404s has to be able to write it
        // down. That is one line of prose rather than a pattern this can
        // recognise, so it goes through the same per-line allowlist every other
        // deliberate exception here uses.
        if (isExempt(rel, lines[i])) continue;
        findings.push({
          check: "plugin-route-mount",
          file: rel,
          line: i + 1,
          message: `names a plugin route at ${found}, but the handler is mounted at ${mount}, so it answers at ${expected}`,
        });
      }
    }
  }

  if (correct === 0) {
    refuse(
      NAMESPACE_SOURCE,
      `nothing documents a plugin route at ${expected}, so this check compared the docs against a shape none of them use. Either the namespace or the mount moved and every reference is now stale, or the pages that named one are gone`
    );
  }
}

export async function internalLinks(repoRoot, tracked, findings) {
  // The published pages are the docs tree, not every `.mdx` git tracks: a
  // package's README.mdx has GitHub as its surface and its own link rules.
  const pages = new Set(tracked.filter(rel => rel.startsWith("docs/") && rel.endsWith(".mdx")));
  const resolves = target => {
    // The query goes with the fragment: neither names a page, and the route
    // root reached with either is still the route root.
    const path = target.split(/[#?]/)[0].replace(/\/+$/, "");
    if (path === "/docs") return true;
    const rel = `docs${path.slice("/docs".length)}`;
    return pages.has(`${rel}.mdx`) || pages.has(`${rel}/index.mdx`);
  };

  for (const rel of tracked) {
    if (!rel.endsWith(".mdx") && !rel.endsWith(".md")) continue;
    if (basename(rel) === "CHANGELOG.md") continue;
    let text;
    try {
      text = readFileSync(join(repoRoot, rel), "utf-8");
    } catch {
      continue;
    }
    for (const { url, type, line } of await linkDestinations(text, rel.endsWith(".mdx"))) {
      const { verb, remedy, docsUrlFinding } = wordingFor(type);
      const docsUrl = isDocsRoute(url) ? docsUrlFinding(resolves(url)) : null;
      if (docsUrl) {
        findings.push({
          check: "internal-docs-link",
          file: rel,
          line,
          message: `${verb} ${url}, ${docsUrl}`,
        });
      }
      // Only a published page: a README linking `./CONTRIBUTING.md` is a link GitHub renders.
      if (pages.has(rel) && isFilePath(url, type)) {
        findings.push({
          check: "internal-docs-link",
          file: rel,
          line,
          message: `${verb} ${url} as a file path; ${remedy}`,
        });
      }
    }
  }
}
