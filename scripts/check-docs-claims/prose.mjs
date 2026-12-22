/**
 * Reading a document as a reader is shown it.
 *
 * Which tracked files are prose about the product, the source with fences and
 * comments dropped as npm renders it, the MDX statements, markup and
 * frontmatter fields a reader never sees taken off, the captions a component
 * tag puts on the page, and the paragraphs a page renders, each on one line.
 * Part of `scripts/check-docs-claims.mjs`, which re-exports it.
 */

import { basename, extname } from "node:path";

/**
 * A document reduced to what a reader is shown.
 *
 * `renderedProse` drops fenced examples and commented-out blocks. This drops
 * the rest of what renders as nothing or as the text inside it, so the phrase
 * is judged as it reaches a reader: an MDX import or comment shows nothing, a
 * code span is a name rather than a claim, and a tag, a link or emphasis around
 * one word leaves only its text.
 *
 * The separator entities are decoded, in every spelling of a space and of a
 * hyphen, because the pattern turns on what sits between the two words; an
 * entity anywhere else in a sentence cannot hide the phrase.
 *
 * ESM statements are removed for MDX only, and only unindented, which is where
 * MDX accepts them. Markdown has no imports at all, so there a line beginning
 * "import" is an ordinary sentence, and an indented one under a list item is
 * that item continuing; treating either as a statement blanks real prose.
 *
 * Frontmatter keeps its title and description, which are published as the page's
 * own metadata, and drops the rest. The forms
 * An image's alternative text is read aloud and shown when the image is not,
 * so it comes out of the tag before the tag goes. The forms
 * that carry a line break carry a space with it: a `<br>` and a trailing
 * backslash both separate the words they sit between, so removing them outright
 * would join those words instead. And `<code>` is the HTML spelling of a code
 * span, so it names a literal on the same terms.
 */
function stripEsm(markdown) {
  const kept = [];
  let inStatement = false;
  for (const line of markdown.split("\n")) {
    if (!inStatement && /^(?:import|export)\b/.test(line)) inStatement = true;
    if (!inStatement) {
      kept.push(line);
      continue;
    }
    kept.push("");
    // A statement ends at its semicolon or its quoted module path. A blank line
    // ends it too, so an unterminated one cannot swallow the document.
    if (/(?:;|["'])[ \t]*;?[ \t]*$/.test(line) || line.trim() === "") inStatement = false;
  }
  return kept.join("\n");
}

/**
 * The frontmatter fields a reader is shown.
 *
 * A page's title and description are published: the description is served
 * verbatim as the page's meta description. The rest of the block is machinery
 * nobody meets.
 *
 * A value may be a folded or literal scalar, whose text is on the indented
 * lines beneath the marker rather than beside it, so those are collected too.
 */
/** What a double-quoted YAML scalar's escapes stand for. */
function decodeYamlEscapes(value) {
  return value
    .replace(/\\x([0-9a-fA-F]{2})/g, (_, hex) =>
      String.fromCharCode(Number.parseInt(hex, 16))
    )
    .replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) =>
      String.fromCharCode(Number.parseInt(hex, 16))
    )
    .replace(/\\U([0-9a-fA-F]{8})/g, (_, hex) =>
      String.fromCodePoint(Number.parseInt(hex, 16))
    )
    .replace(/\\([nt])/g, " ");
}

function publishedFrontmatter(block) {
  const lines = block.split(/\r?\n/);
  const published = [];
  for (let index = 0; index < lines.length; index++) {
    const field = lines[index].match(/^(?:title|description):[ \t]*(.*)$/);
    if (field === null) continue;
    // A quoted value ends at its closing quote and an unquoted one at a
    // comment. YAML publishes neither the quotes nor anything after them.
    // A single-quoted scalar is literal apart from a doubled quote. A
    // double-quoted one spells characters as escapes, and YAML publishes what
    // those stand for, so only that form is decoded.
    const single = field[1].match(/^'((?:[^']|'')*)'/);
    const double = single === null ? field[1].match(/^"((?:\\.|[^"])*)"/) : null;
    let inline;
    if (single !== null) inline = single[1].replace(/''/g, "'");
    else if (double !== null) inline = decodeYamlEscapes(double[1]);
    else inline = field[1].replace(/(?:^|[ \t])#.*$/, "");
    const value = [inline.replace(/^[>|][-+]?[ \t]*$/, "")];
    // A block scalar runs over the indented lines beneath it, and a blank line
    // inside one is a paragraph break rather than its end, so the scan runs to
    // the last indented line instead of stopping at the first gap.
    let last = index;
    for (let probe = index + 1; probe < lines.length; probe++) {
      if (/^[ \t]+\S/.test(lines[probe])) last = probe;
      else if (lines[probe].trim() !== "") break;
    }
    for (let line = index + 1; line <= last; line++) value.push(lines[line].trim());
    index = last;
    published.push(value.join(" ").trim());
  }
  return published.length === 0 ? "" : `${published.join("\n\n")}\n\n`;
}

/**
 * The strings a component tag puts on the page.
 *
 * A list passed in a braces expression is data the component renders, and an
 * attribute named for a caption holds one. Everything else in a tag is
 * configuration, and reading it would fail on a class or a path that happens to
 * carry the words.
 */
const CAPTION_PROPS =
  /^(?:title|label|labels|caption|captions|heading|headings|summary|placeholder|items|options|tabs)$/;

export function componentCaptions(tag) {
  const captions = [];
  for (const [, name, list] of tag.matchAll(
    /\b([a-zA-Z]+)=\{\s*(\[[^\]]*\])\s*\}/g
  )) {
    if (CAPTION_PROPS.test(name)) captions.push(...(list.match(/"[^"\n]*"|'[^'\n]*'/g) ?? []));
  }
  for (const [, name, text] of tag.matchAll(
    /\b([a-zA-Z]+)=("[^"\n]*"|'[^'\n]*')/g
  )) {
    if (CAPTION_PROPS.test(name)) captions.push(text);
  }
  return captions.map(text => text.slice(1, -1)).join(" ");
}

function readableProse(markdown, { mdx }) {
  // A diagram fence is drawn rather than printed, so its labels are read while
  // the syntax around them is not. Pulled out before `renderedProse` drops the
  // fence with every other one.
  const drawn = markdown.replace(
    /^ {0,3}```mermaid\b[\s\S]*?^ {0,3}```[ \t]*$/gm,
    fence =>
      // A `click` binds a node to an address and may carry a tooltip. The
      // address is not drawn and the tooltip is, and which comes first depends
      // on the form, so the addresses go rather than the first string: the
      // callback form has a tooltip and no address at all.
      (fence
        .replace(/^[ \t]*click\b[^\n]*$/gm, directive =>
          (directive.match(/"[^"\n]*"|'[^'\n]*'/g) ?? [])
            .filter(text => !/^["'](?:[a-z][a-z0-9+.-]*:|[./#])/i.test(text))
            .join(" ")
        )
        .match(/"[^"\n]*"|'[^'\n]*'|\[[^\]\n]*\]|\([^)\n]*\)|\|[^|\n]*\||\{[^}\n]*\}/g) ?? [])
        .map(label => label.slice(1, -1))
        .join("\n\n")
  );
  const prose = renderedProse(drawn).replace(
    /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/,
    (_, block) => publishedFrontmatter(block)
  );
  return (mdx ? stripEsm(prose) : prose)
    .replace(/&(?:nbsp|ensp|emsp|thinsp|#0*32|#0*160|#x0*20|#x0*a0);/gi, " ")
    .replace(/&(?:hyphen|dash|#0*45|#x0*2d);/gi, "-")
    .replace(/<code[^>]*>[\s\S]*?<\/code>/gi, " ")
    .replace(
      /<img\b[^>]*?\balt=(?:"([^"]*)"|'([^']*)')[^>]*>/gi,
      (_, quoted, single) => ` ${quoted ?? single} `
    )
    // A component is given its captions as props, so those strings are drawn
    // even though the tag is not. Only the props that carry text: a list passed
    // as data, and the attributes whose names say they hold a caption. A
    // `className` or an `href` is configuration and naming a stylesheet class
    // after the old category is not the project claiming it.
    .replace(/<[A-Z][A-Za-z0-9]*\b[^>]*>/g, (tag, offset, whole) => {
      // A component opening its own line opens a block, so its captions start a
      // paragraph rather than joining the sentence above them.
      const opensLine = offset === 0 || /\n[ \t]*$/.test(whole.slice(0, offset));
      return `${opensLine ? "\n\n" : " "}${componentCaptions(tag)} `;
    })
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/^ {0,3}\[[^\]\n]+\]:[ \t]*\S[^\n]*$/gm, " ")
    .replace(/\\\n/g, " ")
    .replace(/\\([-!"#$%&'()*+,./:;<=>?@[\]^_`{|}~])/g, "$1")
    .replace(/\{\s*\/\*[\s\S]*?\*\/\s*\}/g, " ")
    .replace(/(`+)[\s\S]*?\1/g, " ")
    .replace(/<[^>]+>/g, (tag, offset, whole) =>
      // Same rule as a component: a tag opening its own line opens a block, so
      // what follows is not a continuation of the sentence above it. An inline
      // tag is only punctuation and leaves the sentence intact.
      offset === 0 || /\n[ \t]*$/.test(whole.slice(0, offset)) ? "\n\n" : ""
    )
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]*)\]\[[^\]]*\]/g, "$1")
    .replace(/[*_]/g, "");
}

/**
 * Split where a quotation begins.
 *
 * A quotation and the paragraph above it are two blocks even with no blank line
 * between them, and the marker is stripped before the lines are joined, so
 * without this the two would read as one sentence. The other direction is only
 * a boundary when the line beneath opens a block: plain text there continues
 * the quotation, a tag or a table row does not.
 */
function splitOnQuoteBoundary(block) {
  const blocks = [];
  let current = [];
  let quoted = null;
  for (const line of block.split("\n")) {
    const isQuoted = /^\s*>/.test(line);
    // Entering a quotation is a boundary. Leaving one is only a boundary when
    // the line beneath opens a block of its own: ordinary text there is a lazy
    // continuation of the same paragraph, but a tag or a table row is not, and
    // a blank line has already closed the block by the time this runs.
    const opensBlock = /^\s*[<|]/.test(line);
    const entering = quoted === false && isQuoted;
    const leaving = quoted === true && !isQuoted && opensBlock;
    if ((entering || leaving) && current.length > 0) {
      blocks.push(current.join("\n"));
      current = [];
    }
    current.push(line);
    quoted = isQuoted;
  }
  if (current.length > 0) blocks.push(current.join("\n"));
  return blocks;
}

/**
 * The paragraphs a document renders, each on one line.
 *
 * These files are hand-wrapped, so a sentence is regularly split across source
 * lines and a per-line search would miss the phrase whenever a wrap fell inside
 * it. A blank line ends a paragraph, a list item starts its own and a heading is
 * one line by definition, so closing up the wraps cannot run two separate
 * statements together. A quote marker repeats on every line of a quotation, so
 * it comes off before the lines are joined rather than landing between them.
 */
export function proseParagraphs(markdown, { mdx }) {
  return readableProse(markdown, { mdx })
    .split(/\n\s*\n/)
    .flatMap(block => block.split(/\n(?=\s*(?:[-*+]|\d+[.)])\s)/))
    .flatMap(block => block.split(/\n(?=\s*#{1,6}\s)/))
    .flatMap(block => {
      const heading = block.match(/^(\s*#{1,6}\s[^\n]*)\n([\s\S]+)$/);
      return heading ? [heading[1], heading[2]] : [block];
    })
    .flatMap(splitOnQuoteBoundary)
    .map(paragraph =>
      paragraph
        .replace(/^[ \t]*>+[ \t]?/gm, "")
        .replace(/\s+/g, " ")
        .trim()
    )
    .filter(Boolean);
}

/** Files whose prose is a claim about the product. CHANGELOGs are excluded everywhere: they are
 *  Changesets' historical record, and rewriting history to satisfy a lint is worse than the lint. */
export function proseFiles(tracked) {
  return tracked.filter(rel => {
    if (basename(rel) === "CHANGELOG.md") return false;
    const ext = extname(rel);
    if (ext === ".md" || ext === ".mdx") return true;
    return (
      (ext === ".ts" || ext === ".tsx" || ext === ".mjs") && rel.split("/")[0] === "packages"
    );
  });
}

/**
 * Drop what npm will not render as prose before looking for these sections.
 *
 * A fenced example showing a README skeleton, or a commented-out block, contains the
 * very headings this checks for — so testing the raw source would pass a package
 * whose only `## Install` is inside a code sample. The check would then be satisfied
 * by the appearance of the thing rather than the thing.
 */
export function renderedProse(markdown) {
  return (
    markdown
      // Comments first. A fence marker inside a comment is not a fence, and running
      // the fence rules first let `<!--\n```\n-->` swallow the rest of the file —
      // reporting real sections after it as missing, which is a red on a correct
      // README and the worst direction for this check to fail in.
      .replace(/<!--[\s\S]*?-->/g, "")
      // Then paired fences, then an unpaired one. An opening fence with no closing
      // fence renders as code all the way to the end of the file, so stopping at
      // paired blocks would leave that tail in `prose` and let a truncated example
      // satisfy the very sections this is checking for.
      .replace(/^ {0,3}(`{3,}|~{3,})[\s\S]*?^ {0,3}\1[^\n]*$/gm, "")
      .replace(/^ {0,3}(`{3,}|~{3,})[\s\S]*$/m, "")
  );
}
