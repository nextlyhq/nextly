/**
 * Reading the documentation and extracting its TypeScript samples.
 *
 * The repository root every other module resolves paths from (two folders up
 * from this file, which sits one folder deeper than the entry script), the fence
 * patterns for Markdown and for Markdown held in a template literal, the
 * unterminated-fence check, the extension a sample is compiled under, and the
 * walk over `docs/` and the package and template READMEs that yields the
 * samples. Part of `scripts/check-doc-samples.mjs`, which re-exports it.
 */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = fileURLToPath(new URL("../..", import.meta.url));

/**
 * A fenced block in Markdown, or in a Markdown string inside a template literal.
 *
 * The language token may be followed by metadata on the same line, as in
 * a fence opening with `typescript title="src/db.ts"`. Requiring a newline
 * straight after the token dropped 46 of the 327 TypeScript fences in the
 * documentation without saying so, which is the failure this whole check exists
 * to prevent: a smaller number that still reads like a clean one.
 *
 * Both delimiters are LINE-ORIENTED, and the closer must be at least as long as
 * the opener, which is what Markdown itself requires. An unanchored closer
 * stopped the capture at three backticks appearing inside a string or a comment,
 * so the audit compiled a truncated sample, could report a parse error the page
 * does not have, and silently dropped the rest of the block. It also read a
 * four-backtick fence — the form a page uses when its content contains a fence —
 * as a three-backtick one.
 */
// One pattern per representation, chosen by the surface, so an escaped
// delimiter can never close a raw fence or the other way round. A single
// pattern that accepted either form read `` ```\` `` inside a comment as a
// closer and truncated the block there.
//
// `\r` is tolerated around the closer: a checkout with CRLF endings leaves one
// after the delimiter, and without this every fence but the last in such a file
// is dropped from the gate and the audit without a word.
//
// A CONTAINER PREFIX is allowed before either delimiter and stripped from the
// body. A blockquoted fence is ordinary Markdown, and `plugins/admin-ui.mdx`
// has two; anchoring on whitespace alone dropped both from the gate and the
// audit, which the loose pattern this replaced had at least found.
// Both delimiter families. CommonMark allows `~~~` as well as ```` ``` ````, and
// recognising only backticks meant a `~~~ts` block was invisible: it entered no
// count, so publishing one that does not compile lowered no coverage number and
// passed. The closing run is a backreference, so a fence still has to close with
// what it opened with.
const RAW_FENCE =
  /(?:^|\n)([ \t]*(?:>[ \t]*)*)(```+|~~~+)(\w*)([^\n]*)\n([\s\S]*?)\r?\n[ \t]*(?:>[ \t]*)*\2[`~]*[ \t\r]*(?=\n|$)/g;

const ESCAPED_FENCE =
  /(?:^|\n)([ \t]*(?:>[ \t]*)*)((?:\\`){3,})(\w*)([^\n]*)\n([\s\S]*?)\r?\n[ \t]*(?:>[ \t]*)*\2(?:\\`)*[ \t\r]*(?=\n|$)/g;

/**
 * Take the blockquote markers off a body, and only when it had them.
 *
 * Stripping unconditionally would eat a `>` that opens a line of real code.
 */
const stripContainer = (body, prefix) =>
  prefix.includes(">")
    ? body
        .split("\n")
        .map(line => line.replace(/^[ \t]*>[ \t]?/, ""))
        .join("\n")
    : body;

/** Unescape what a TypeScript template literal escapes. */
const unescapeTemplate = s =>
  s.replaceAll("\\`", "`").replaceAll("\\${", "${").replaceAll("\\\\", "\\");

/** Is this sample TypeScript we can compile, rather than shell or output? */
const isTypeScript = lang =>
  lang === "typescript" || lang === "ts" || lang === "tsx";

/** JSX needs a .tsx extension or the parser reads `<` as a type argument. */
const looksLikeJsx = code => /<\/[A-Za-z]|\/>/.test(code);

/**
 * A TypeScript fence that opens and never closes.
 *
 * `matchAll` yields nothing for one, so the sample is not extracted, not
 * counted and not compiled. On an existing page the coverage ratchet catches
 * the loss; on a NEW page, or one that had no TypeScript before, there is no
 * held count to fall below, so a malformed block changes no protected value and
 * passes while the rest of the page renders as code. Breaking a fence and then
 * rewriting the baseline over the broken tree is how this gate was defeated
 * once already, from the inside.
 *
 * Returns the opening lines, one per unterminated fence, so the report can say
 * where to look.
 */
export function unterminatedFences(text) {
  const opener = /^[ \t]*(?:>[ \t]*)*(```+|~~~+)(\w*)/;
  const open = [];
  for (const line of text.split("\n")) {
    const m = line.match(opener);
    if (!m) continue;
    const last = open[open.length - 1];
    // A closer carries the delimiter and nothing else. Checking only that the
    // language capture was empty accepted ```` ```{.foo} ```` as one, because
    // `\w*` matches nothing before a brace; `extractFrom` rejects that line, so
    // the fence went neither extracted nor reported.
    const closes =
      last &&
      m[1].startsWith(last.delimiter) &&
      /^[ \t]*(?:>[ \t]*)*(?:```+|~~~+)[ \t\r]*$/.test(line);
    if (closes) open.pop();
    else if (!last) open.push({ delimiter: m[1], lang: m[2], line });
  }
  return open.filter(f => isTypeScript(f.lang)).map(f => f.line.trim());
}

export function extractFrom(kind, text, file) {
  const out = [];
  // `source` keeps the body as written, before trimming, for the content key
  // the baseline holds its findings by: trimming drops the first line's
  // indentation, and an edit to it is an edit to the sample.
  const push = (code, index, lang, meta = "") => {
    const trimmed = code.trim();
    if (trimmed)
      out.push({ file, index, code: trimmed, lang, meta, source: code });
  };
  if (kind === "fenced-in-template-literal" || kind === "markdown-dir") {
    // A Markdown FILE is not a template literal, so its backslashes are already
    // what the reader sees. Unescaping them anyway rewrote the source before
    // compiling it: `/\\\\/` became the unterminated `/\\/`, which reports a
    // syntax error the page does not have and takes the whole sample out of
    // semantic checking behind it.
    const literal = kind === "fenced-in-template-literal";
    for (const m of text.matchAll(literal ? ESCAPED_FENCE : RAW_FENCE)) {
      // 1 is the container prefix, 2 the delimiter, 3 the language token,
      // 4 the rest of the info string, 5 the body.
      if (!isTypeScript(m[3])) continue;
      const body = stripContainer(m[5], m[1]);
      push(literal ? unescapeTemplate(body) : body, out.length, m[3], m[4]);
    }
  } else if (kind === "template-literal-consts") {
    // Exported const NAME = `...`; where the body is TypeScript, not Markdown.
    for (const m of text.matchAll(/export const (\w+) = `([\s\S]*?)`;/g)) {
      const code = unescapeTemplate(m[2]);
      if (/\b(import|export|const|function)\b/.test(code)) push(code, m[1]);
    }
  } else if (kind === "index-code") {
    // indexCode: "..." — a JSON-escaped single-line string.
    for (const m of text.matchAll(/indexCode:\s*("(?:[^"\\]|\\.)*")/g)) {
      try {
        push(JSON.parse(m[1]), out.length);
      } catch {
        push(m[1], out.length);
      }
    }
  }
  return out;
}

/**
 * Which extension a sample has to be compiled under.
 *
 * A fence that SAYS tsx is compiled as tsx, whatever its body looks like. The
 * two parsers disagree on more than tags: `const id = <T>(x: T) => x;` is a
 * generic arrow in a .ts file and an unclosed element in a .tsx one, so a
 * sample advertised as tsx would have been checked under rules a reader
 * pasting it never gets.
 */
export const extensionFor = sample => {
  // A stated filename wins over anything inferred from the body. A fence
  // headed `ts title="nextly.config.ts"` advertises the file a reader is meant
  // to paste it into, and compiling it as TSX because it happens to contain
  // angle brackets checks it under rules that reader never gets. 46 fences in
  // these pages name a file, and the names carry real extensions.
  //
  // Not for a file this harness built, though. A rebuilt sample carries the
  // original fence's metadata, and the concatenation of earlier fences in front
  // of it is not the file that title names: forcing `.ts` on it when the pasted
  // part contains JSX makes it fail to parse for a reason the page does not
  // have. `prependedLines` is only set on a rebuild.
  const stated = sample.prependedLines
    ? undefined
    : sample.meta?.match(/\.(tsx?)\b/)?.[1];
  if (stated) return stated;
  return sample.lang === "tsx" || looksLikeJsx(sample.code) ? "tsx" : "ts";
};

/**
 * The documentation this repository owns and publishes.
 *
 * nextly-site fetches these pages and can measure them, but its copy is
 * gitignored and refetched on every build, so a fix made there is overwritten
 * by the next deploy. This is where they can actually be fixed, so this is
 * where they are gated.
 */
/**
 * The README of every package and template, which is documentation a user
 * meets BEFORE anything under `docs/`.
 *
 * These carry install and usage examples, and until they were added here
 * nothing compiled them: `check-docs-compile` reads `docs/` and this gate read
 * `docs/`, so the first code a reader copies was the only code no gate had an
 * opinion about. One of them called `defineConfig` without importing it, which
 * is a paste that cannot work and which review rather than tooling caught.
 *
 * Collected here rather than by a second checker so they pass through the
 * SAME extraction, the same reader-owned classification and the same ratchet.
 * A parallel gate would need its own copy of all three, and a second baseline
 * is a second thing that goes stale — which this repository has already been
 * red over once.
 */
export const README_ROOTS = ["packages", "templates"];

function readmePages() {
  return README_ROOTS.flatMap(base => {
    const dir = join(ROOT, base);
    if (!existsSync(dir)) return [];
    return readdirSync(dir, { withFileTypes: true })
      .filter(entry => entry.isDirectory())
      .map(entry => join(dir, entry.name, "README.md"))
      .filter(file => existsSync(file));
  });
}

export function collectDocSamples() {
  const root = join(ROOT, "docs");
  if (!existsSync(root)) return null;
  // `fetch-docs.mjs` removes the destination before copying, so an interrupted
  // fetch leaves a partial tree that looks exactly like a complete one. This
  // repository already has the post-condition for that; auditing a partial tree
  // would report plausible totals that are quietly short.
  const walk = dir =>
    readdirSync(dir, { withFileTypes: true }).flatMap(e =>
      e.isDirectory()
        ? walk(join(dir, e.name))
        : e.name.endsWith(".mdx")
          ? [join(dir, e.name)]
          : []
    );
  const pages = [...walk(root), ...readmePages()].map(full => ({
    file: relative(ROOT, full),
    text: readFileSync(full, "utf-8"),
  }));
  // A fence that never closes is checked here rather than inferred from a
  // count, because on a page with no held count there is nothing for a count to
  // fall below.
  const broken = pages.flatMap(page =>
    unterminatedFences(page.text).map(line => `${page.file}: ${line}`)
  );
  if (broken.length > 0) {
    const detail = broken.map(line => `  ${line}`).join("\n");
    const err = new Error(
      `these TypeScript fences open and never close, so the samples in them ` +
        `are not extracted and the rest of each page renders as code:\n${detail}`
    );
    // Marked, because the caller treats a failure to read the tree as a reason
    // to stop quietly. This is the opposite: a page IS readable and is wrong,
    // and stopping quietly is how a broken fence gets recorded as normal.
    err.brokenFences = broken;
    throw err;
  }
  return pages.flatMap(page =>
    extractFrom("markdown-dir", page.text, page.file)
  );
}
