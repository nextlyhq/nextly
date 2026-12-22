/**
 * The documented API key prefix, compared against the one the service issues.
 *
 * Where the prefix is declared, the bearer, format and concrete-key examples
 * the docs are read for, what counts as a placeholder, the comment blanking
 * that keeps every offset in place, the split of TypeScript into its comments
 * and its code, and the check itself, which records the repairs `--fix`
 * writes. Part of `scripts/check-docs-claims.mjs`.
 */

import { readFileSync } from "node:fs";
import { basename, join } from "node:path";

import { proseFiles } from "./prose.mjs";

/** Where the API key prefix is declared. One file, so a moved declaration is a refusal. */
const KEY_PREFIX_SOURCE = "packages/nextly/src/domains/auth/services/api-key-service.ts";

/**
 * The declaration itself, anchored so prose cannot stand in for it.
 *
 * `^[ \t]*(?:export )?const` is the load-bearing part. Matching the name anywhere in the file
 * would accept `// const KEY_PREFIX = "nx_live_"` left behind for context after the live
 * constant was renamed, and the check would then hold the docs to a value the service no longer
 * issues while reporting clean.
 */
const KEY_PREFIX_DECLARATION = /^[ \t]*(?:export[ \t]+)?const[ \t]+KEY_PREFIX[ \t]*=[ \t]*"([^"]+)"/gm;

/**
 * A bearer example naming a concrete key rather than a placeholder.
 *
 * `Bearer <key>` and `Bearer <token>` never reach here, since the leading `[A-Za-z]` cannot
 * match `<`. Symbolic placeholders can, and `isPlaceholder` decides those.
 *
 * The separator allows AT MOST ONE line break, so an example wrapped after the scheme is still
 * one example while `Bearer` ending a paragraph is not joined to an underscored word opening
 * the next. Markdown renders a single break as a space and a blank line as a boundary, and this
 * is where that distinction has to be drawn.
 *
 * The SCHEME is matched case-insensitively because RFC 7235 makes it so: `bearer` is a valid
 * HTTP request. The CREDENTIAL is compared case-sensitively, and the two are not the same
 * decision. A key is authenticated by `sha256` of the whole string, so `NX_LIVE_...` hashes to
 * something else and can never match a stored key. Documentation showing it teaches a header
 * that cannot work, which is exactly what this check is for, so it is reported rather than
 * excused.
 */
const BEARER_EXAMPLE =
  /Bearer(?:[ \t]+|[ \t]*\r?\n[ \t]*)([A-Za-z][A-Za-z0-9_-]*)/gi;

/**
 * Whether a bearer token is a credential rather than the word "token".
 *
 * The pattern deliberately matches any word after the scheme, because requiring an underscore
 * missed `Bearer sk-live-EXAMPLE` and `Bearer abc123`: both are concrete headers a reader would
 * copy and neither can authenticate. Deciding here rather than in the pattern keeps the two
 * questions apart, since "what follows Bearer" and "is that a key" have different answers.
 *
 * A separator or a digit is what tells them apart in running prose, which says "send a Bearer
 * token" and "a Bearer header was present", and those words carry neither.
 *
 * A header written out in full needs no such guess. `Authorization: Bearer abcdef` is a line a
 * reader copies, and it cannot authenticate whatever its shape, so the scheme having been
 * spelled with its header name is enough on its own.
 */
const EXPLICIT_HEADER = /Authorization:[ \t]*$/i;

function isCredential(token, explicitHeader) {
  return explicitHeader || /[_-]/.test(token) || /[0-9]/.test(token);
}

/**
 * Whether a token is a placeholder a reader substitutes rather than a key the docs claim to
 * issue.
 *
 * `Bearer YOUR_API_KEY` is an instruction, not a format, and reporting it would have the
 * always-run docs job block a correct page.
 *
 * Recognised by its WORDS rather than by being capitals. Reading every uppercase token as a
 * placeholder excuses any retired prefix spelled in caps: `SK_LIVE_EXAMPLE` would be waved
 * through while the docs taught a header that cannot authenticate. Every segment has to be a
 * word documentation uses to mean "replace me", so `YOUR_API_KEY` qualifies and `SK_LIVE_` does
 * not, because `SK` and `LIVE` name a vendor and an environment.
 *
 * That also keeps `NX_LIVE_...` reported. It is a mis-cased key, and a key is authenticated by
 * `sha256` of the whole string, so that header cannot work; excusing it would make this check
 * tolerate the one defect it exists to catch.
 */
const PLACEHOLDER_WORDS = new Set([
  "YOUR",
  "MY",
  "THE",
  "A",
  "AN",
  "API",
  "KEY",
  "KEYS",
  "TOKEN",
  "SECRET",
  "VALUE",
  "PLACEHOLDER",
  "EXAMPLE",
  "HERE",
  "REPLACE",
  "INSERT",
  "PASTE",
  "XXX",
  "XXXX",
  "ABC",
  "TODO",
]);

function isPlaceholder(token) {
  if (/[a-z]/.test(token)) return false;
  return token.split(/[-_]/).every(word => PLACEHOLDER_WORDS.has(word));
}

/** Tests and fixtures, whose bearer headers are for other services and prove nothing here. */
const TEST_FILE = /(?:^|\/)__tests__\/|\.(?:test|spec)\.[cm]?[jt]sx?$/;

/**
 * A key format documented without the authorization scheme.
 *
 * `nx_live_<base64url-32-bytes>` and `nx_live_...` state what a key looks like as plainly as a
 * bearer header does, and the file that DECLARES the prefix documents it this way three times.
 * Matching only `Bearer` examples would let those advertise a retired prefix indefinitely while
 * one updated bearer example kept the population guard satisfied.
 *
 * Read wherever the surrounding text is talking about a key, since nothing in the shape of a
 * token says it is a credential: run against the tree, this pattern reads
 * `idx_comp_<slug>_parent` in `api/field-groups.ts` as a key prefix, which is an index name.
 * The sentence is what separates them, so `KEY_VOCABULARY` gates every surface.
 *
 * The trailing placeholder is the other half of that narrowness. Requiring `<` or `...` is what
 * keeps this to a STATED FORMAT rather than any snake_case token: measured across the tree,
 * dropping it and matching concrete tokens instead reports `change_column_type`,
 * `actor_user_id`, `single_pricings_pkey` and nineteen more like them, because a doc comment
 * that says "primary key" or "key column" satisfies the vocabulary as readily as one about
 * credentials. `CONCRETE_KEY_EXAMPLE` covers the concrete form where that is safe.
 */
const KEY_FORMAT_EXAMPLE = /\b([a-z][a-z0-9]*(?:_[a-z0-9]+)+_)(?=<|\.\.\.)/g;

/**
 * A key written out in full rather than trailed off, as `"nx_live_abcdefgh"`, or the prefix
 * quoted on its own, as "keys carry the `nx_live_` prefix".
 *
 * The file that declares the prefix does both: the display prefix a masked UI renders, and a
 * bare mention of the prefix in the paragraph explaining what it is for. Neither trails off, so
 * neither is visible to the placeholder form, and both are as able to go stale as any header.
 *
 * Read in that file and nowhere else, and the measurement is the reason: this pattern applied
 * across every key-talking context reports twenty-two database identifiers, `change_column_type`
 * and `single_pricings_pkey` among them, against one real example, because "primary key" and
 * "key column" are sentences about keys too. Inside the declaring file it reports that one
 * example and nothing else, since every comment there is about this credential.
 */
const CONCRETE_KEY_EXAMPLE = /["'`]([a-z][a-z0-9]*(?:_[a-z0-9]+)+_[A-Za-z0-9]*)["'`]/g;

/**
 * The prefix an example claims, which is its leading run of underscore-separated segments.
 *
 * Compared for EQUALITY against the declaration rather than with `startsWith`, which passes
 * anything the declared value is a prefix of. Shortening `nx_live_` to `nx_` would leave every
 * `nx_live_...` example in the tree satisfying `startsWith("nx_")`, so the docs and the source
 * could both keep advertising a format nothing issues while this reported clean.
 *
 * An example writing out a full literal key whose random half contains an underscore reads as a
 * different prefix and is reported. That is the right answer twice over: the documented form is
 * `nx_live_...` or `nx_live_<random>`, and a real key in documentation is something a person
 * should look at.
 */
const DOCUMENTED_PREFIX = /^[A-Za-z][A-Za-z0-9]*(?:_[A-Za-z0-9]+)*_/;

/**
 * Doc comments that are talking about an API key.
 *
 * A bare `something_<placeholder>` says nothing about what it is. Run against the tree, a
 * pattern for that shape reads `idx_comp_<slug>_parent` in `api/field-groups.ts`, which is an
 * index name, so the surrounding sentence has to decide. Every block that documents the key
 * format says so plainly: `api-key-service.ts` heads its with "Key Format", and
 * `direct-api/types/rbac.ts` calls its examples the raw key value. The index-name block does
 * not use the word at all.
 */
const KEY_VOCABULARY = /\bkeys?\b/i;

/** A doc comment, matched against text `sourceComments` has already reduced to those. */
const DOC_COMMENT = /\/\*\*[\s\S]*?\*\//g;

/**
 * A Markdown paragraph, which is the sentence a bare format sits in.
 *
 * A fenced block counts as one, because a key format is usually shown inside one and the
 * heading or sentence that introduces it is not what the fence contains. Splitting on blank
 * lines therefore keeps the fence with nothing, so `KEY_VOCABULARY` has to find the word inside
 * it: `nx_live_<base64url-32-bytes>` sits under a `Key Format` heading, and the fenced examples
 * in this repository all carry the word themselves.
 */
const PARAGRAPH = /[^\n]+(?:\n[^\n]+)*/g;

/** HTML and MDX comments, which a reader never sees and a generator never publishes. */
const NON_RENDERED_COMMENT = /<!--[\s\S]*?-->|\{\s*\/\*[\s\S]*?\*\/\s*\}/g;

/** Fenced blocks, closed or running to end of file, as `renderedProse` also counts them. */
const FENCED_BLOCK = /^ {0,3}(`{3,}|~{3,})[\s\S]*?^ {0,3}\1[^\n]*$|^ {0,3}(?:`{3,}|~{3,})[\s\S]*$/gm;

/**
 * An inline code span, which prints its contents as typed.
 *
 * A span cannot cross a blank line in CommonMark, and holding it to a single line here is the
 * safe direction: reading too far would protect ordinary prose and stop a genuine hidden
 * comment from being blanked.
 *
 * Indented code blocks are deliberately not protected. Four spaces means a code block after a
 * blank line and a continuation inside a list item, and guessing wrong the other way blocks a
 * correct page on a job that always runs. A comment example that matters can be fenced.
 */
const INLINE_CODE = /(`+)(?:(?!\1)[^\n])+\1/g;

/**
 * Blank out comments while keeping every offset and line break where it was.
 *
 * `renderedProse` would be the obvious reuse and is wrong here: it also strips fenced blocks,
 * and the fenced blocks are where the bearer examples live. This removes only what a reader
 * cannot see, and pads rather than deletes so a match's offset still names its real line.
 *
 * Comment SYNTAX inside rendered code is not a comment. A fenced TSX sample, or an inline span
 * showing `{/* Authorization: Bearer sk_live_... *\/}`, is printed to the reader verbatim, so
 * blanking it would hide a wrong prefix from the check while every other example kept the
 * population above zero. Both are located first and anything starting inside one is left
 * exactly as it is.
 */
function blankComments(text) {
  const rendered = [];
  for (const fence of text.matchAll(FENCED_BLOCK)) {
    rendered.push([fence.index, fence.index + fence[0].length]);
  }
  // Spans are collected from the text with fences already accounted for, so a stray backtick
  // inside a fenced block cannot pair with one outside it.
  for (const span of text.matchAll(INLINE_CODE)) {
    const start = span.index;
    if (rendered.some(([open, close]) => start >= open && start < close)) continue;
    rendered.push([start, start + span[0].length]);
  }
  return text.replace(NON_RENDERED_COMMENT, (match, offset) =>
    rendered.some(([open, close]) => offset >= open && offset < close)
      ? match
      : match.replace(/[^\n]/g, " ")
  );
}

/**
 * The documented API key prefix, compared against the one the service issues.
 *
 * A documented prefix belonging to another vendor, or differing between a code sample and the
 * sentence describing it a few lines away, is invisible without this. Nothing catches it at
 * runtime: a key is looked up by hash, so a wrong prefix is an ordinary authentication failure
 * with no hint that the format was the problem. The docs are also the source of
 * `llms-full.txt`, so a wrong format reaches coding agents as readily as readers.
 *
 * The prefix is READ from the declaration rather than restated here. A second copy of "what a
 * key looks like" is the thing that lets the docs and the code drift apart.
 *
 * This lives here rather than in a vitest suite in `packages/nextly` for two reasons, both
 * measured: that package is not in the CI `Test` step's filter list, so the suite ran in no job
 * at all; and `packages/nextly/turbo.json` names a single docs file as an external input, so a
 * change to any other page leaves the task hash unmoved and turbo replays the previous pass.
 * This script runs in the `comments` job, which is deliberately not gated on the inert
 * decision, so it runs on a docs-only commit, which is exactly when this regresses.
 */
/**
 * Split TypeScript into its comments and its code, keeping every offset and line break.
 *
 * Both halves are needed and for opposite reasons.
 *
 * Blanking the COMMENTS is how `KEY_PREFIX_DECLARATION` is read. That pattern is anchored to
 * the start of a line, which stops a `//`-commented copy standing in for the real thing, but a
 * block comment does not indent what it contains, so `/*` on its own line followed by
 * `const KEY_PREFIX = "nx_old_";` matches as readily as the declaration. Where issuance has
 * since moved to a differently named constant, that stale copy is the only match, and the check
 * reads it and holds the docs to a value nothing issues.
 *
 * Keeping only the DOC COMMENTS is how a TypeScript file is read as documentation. What a
 * reader is shown of a `.ts` file is its JSDoc; the code beside it is machinery, and so is a
 * `//` note to whoever maintains it. An email provider that builds
 * `Authorization: "Bearer vendor_key"` at runtime, or explains in a line comment that the
 * vendor wants one, is doing its job rather than documenting a Nextly key, and judging either
 * would block an always-run job over a correct integration.
 *
 * `/**` and not `/*`, so the boundary is the form that gets published. Attachment to an
 * exported declaration would be the stricter rule and is the wrong one: the key format is
 * stated in `api-key-service.ts`'s file-level block, which is attached to nothing, and
 * requiring an export would drop exactly the examples this check exists to hold.
 *
 * String literals are tracked rather than skipped over, because `//` inside one begins no
 * comment and blanking from it would swallow the rest of the line, the declaration included.
 * A regex literal containing a slash pair is read as a comment and over-blanks; that costs a
 * `key-prefix-undeclared` refusal rather than a false pass, which is the direction to be wrong
 * in, and this file has none.
 */
function partitionSource(text, keep) {
  let out = "";
  let index = 0;
  // A short tail of the code emitted so far, enough to see a closing bracket or a keyword.
  let previous = "";
  const blank = character => (character === "\n" ? "\n" : " ");
  // Three kinds, not two. "is this a comment" decides blanking and "is this documentation"
  // decides extraction, and they disagree on a `//` note and a plain `/*` block: both are
  // comments, neither is published. Collapsing them leaves ordinary block comments emitted
  // verbatim while reading the declaration, which is the case the anchor exists to refuse.
  const emit = (character, kind) =>
    (keep === "code" ? kind === "code" : kind === "doc") ? character : blank(character);
  while (index < text.length) {
    const here = text[index];
    const next = text[index + 1];
    if (here === "/" && next === "/") {
      while (index < text.length && text[index] !== "\n") {
        out += emit(text[index], "comment");
        index += 1;
      }
      continue;
    }
    if (here === "/" && next === "*") {
      const close = text.indexOf("*/", index + 2);
      const stop = close === -1 ? text.length : close + 2;
      // `/**` is the published form. `/*` is a note, and `/**/` is an empty one rather than a
      // doc block, so the character after the second star has to be something.
      const kind =
        text[index + 2] === "*" && text[index + 3] !== "/" ? "doc" : "comment";
      for (; index < stop; index += 1) out += emit(text[index], kind);
      continue;
    }
    // A regex literal, which is the other thing that can hold a stray slash-star.
    //
    // `/[/*]/` sitting before a doc comment must not open one at the character-class slash and
    // eat through the JSDoc terminator. Which way that fails depends on what the caller wants:
    // reading the DECLARATION it over-blanks and the check refuses, and reading the file as
    // documentation it drops the doc comment and the check reports clean. The second is a
    // silent pass, so the literal is consumed here rather than left to either.
    //
    // Comments are recognised first, exactly as a JavaScript lexer does, so `/*` and `//` never
    // reach here and only the ambiguity between division and a regex is left. The previous
    // significant character settles it: a value can end with a name, a number or a closing
    // bracket, and a slash after one of those is division.
    if (here === "/" && next !== "/" && next !== "*") {
      if (!/[\w$)\]]$/.test(previous) || /\b(?:return|typeof|case|in|of|new|delete|void|throw)$/.test(previous)) {
        out += emit(here, "code");
        index += 1;
        let inClass = false;
        while (index < text.length && text[index] !== "\n") {
          const character = text[index];
          out += emit(character, "code");
          index += 1;
          if (character === "\\") {
            if (index < text.length) {
              out += emit(text[index], "code");
              index += 1;
            }
            continue;
          }
          if (character === "[") inClass = true;
          else if (character === "]") inClass = false;
          else if (character === "/" && !inClass) break;
        }
        previous = "/";
        continue;
      }
    }
    if (here === '"' || here === "'" || here === "`") {
      // Only a template literal spans lines. A quoted string cannot hold a raw newline, so
      // ending the scan at one is exact, and it is what stops an apostrophe in JSX text from
      // opening a span that never closes: `<p>don't</p>` would otherwise run to the next
      // apostrophe in the file and blank every doc comment in between, which is a bearer
      // example this never judges while other files hold the examined count above zero.
      //
      // A backslash-newline continuation is still a string, and stays one: the escape branch
      // consumes that newline before this test can see it.
      const spansLines = here === "`";
      out += emit(here, "code");
      index += 1;
      while (
        index < text.length &&
        text[index] !== here &&
        (spansLines || text[index] !== "\n")
      ) {
        if (text[index] === "\\") {
          out += emit(text[index], "code");
          index += 1;
          if (index < text.length) {
            out += emit(text[index], "code");
            index += 1;
          }
          continue;
        }
        out += emit(text[index], "code");
        index += 1;
      }
      // Consumes the closing delimiter. An unterminated string stopped at a newline instead,
      // and that newline belongs to the file rather than to the string, so it is left for the
      // outer loop and the line count stays right.
      if (index < text.length && text[index] === here) {
        out += emit(text[index], "code");
        index += 1;
      }
      previous = "x";
      continue;
    }
    out += emit(here, "code");
    if (!/\s/.test(here)) previous = (previous + here).slice(-8);
    index += 1;
  }
  return out;
}

/** The file with its comments padded out, leaving the code a parser would see. */
const blankSourceComments = text => partitionSource(text, "code");

/** The file with its code padded out, leaving what a reader is shown of it. */
export const sourceComments = text => partitionSource(text, "comments");

export function documentedKeyPrefix(
  repoRoot,
  tracked,
  packages,
  findings,
  isExempt,
  repairs
) {
  if (!tracked.includes(KEY_PREFIX_SOURCE)) {
    findings.push({
      check: "key-prefix-source-missing",
      file: KEY_PREFIX_SOURCE,
      line: null,
      message:
        "the file declaring the API key prefix is not tracked, so the docs cannot be checked against it",
    });
    return;
  }

  let source;
  try {
    source = readFileSync(join(repoRoot, KEY_PREFIX_SOURCE), "utf-8");
  } catch {
    findings.push({
      check: "key-prefix-source-missing",
      file: KEY_PREFIX_SOURCE,
      line: null,
      message:
        "could not be read, so the documented key prefix has nothing to be compared against",
    });
    return;
  }

  // Fails closed. If the declaration is renamed, moved or duplicated, this refuses rather than
  // quietly checking the docs against nothing.
  const declarations = [...blankSourceComments(source).matchAll(KEY_PREFIX_DECLARATION)];
  if (declarations.length !== 1) {
    findings.push({
      check: "key-prefix-undeclared",
      file: KEY_PREFIX_SOURCE,
      line: null,
      message: `expected exactly one KEY_PREFIX declaration to read, found ${String(declarations.length)}`,
    });
    return;
  }
  const prefix = declarations[0][1];

  // Every prose surface, not just `docs/`. ARCHITECTURE.md publishes a bearer example too, and
  // a scope that named one directory would have left it unguarded.
  //
  // TypeScript under `packages/` is in scope for the same reason. `shared/types/config.ts`
  // documents `Authorization: Bearer nx_live_...` in JSDoc that ships in the package's
  // declarations, so it is an example a reader is shown in their editor, and a Markdown-only
  // scope would let it go stale while every published page was updated and the check passed.
  //
  // Tests are dropped. Their bearer headers belong to other services and to fixtures, so
  // judging them against the Nextly prefix would report a defect that is not one.
  //
  // So are private packages. `eslint-config`, `tsconfig` and their neighbours are build
  // machinery that npm never receives, so a comment in one reaches no consumer and documents
  // nothing. `publishedPackages` already decides this for every other check here, and asking
  // it again is what keeps the two answers from drifting apart.
  //
  // Derived as "has a manifest that publishing did not return", not as "was returned by
  // publishing". A directory whose manifest is missing or unreadable stays IN scope, so a
  // package cannot drop out of this check by losing the file that describes it. Unreadable is
  // separately reported.
  const published = new Set(packages.map(pkg => basename(pkg.dir)));
  const withManifest = tracked
    .filter(rel => /^packages\/[^/]+\/package\.json$/.test(rel))
    .map(rel => rel.split("/")[1]);
  const privatePackages = new Set(
    withManifest.filter(name => !published.has(name))
  );
  //
  // Changesets are dropped for the reason the per-line checks drop them: they quote the claim
  // being corrected, so a note saying "replace `Bearer sk_old_EXAMPLE`" describes the fix and
  // is not a page anyone reads.
  const prose = proseFiles(tracked).filter(
    rel =>
      !TEST_FILE.test(rel) &&
      !rel.startsWith(".changeset/") &&
      !privatePackages.has(rel.split("/")[1])
  );

  let examined = 0;

  for (const rel of prose) {
    let text;
    try {
      text = readFileSync(join(repoRoot, rel), "utf-8");
    } catch {
      continue; // unreadable-manifest already reports a file the index names and disk lacks
    }
    // Read each file as what it SHOWS a reader. In Markdown that is everything except the
    // comments a generator never publishes; in TypeScript it is exactly the comments, since
    // the code beside them builds headers rather than documenting Nextly's.
    //
    // Matched over the whole file rather than line by line, so an example wrapped after the
    // scheme is still found. Both readers pad rather than delete, so a match's offset still
    // names its real line.
    const markdown = rel.endsWith(".md") || rel.endsWith(".mdx");
    const scanned = markdown ? blankComments(text) : sourceComments(text);

    // A bearer header and a bare format claim the same thing, so they are judged together.
    // Keyed by where the token starts, because `Bearer nx_live_...` satisfies both patterns
    // and is one example rather than two.
    const candidates = new Map();
    for (const match of scanned.matchAll(BEARER_EXAMPLE)) {
      const explicitHeader = EXPLICIT_HEADER.test(
        scanned.slice(Math.max(0, match.index - 24), match.index)
      );
      candidates.set(match.index + match[0].length - match[1].length, {
        match,
        explicitHeader,
      });
    }
    // Bare formats are read wherever a doc comment is talking about a key. `rbac.ts` publishes
    // three of them with no scheme, in JSDoc that ships in the package's declarations, so
    // scoping this to the declaring file left editor-visible examples free to go stale.
    // The unit of context differs by file type and the test does not: a paragraph in Markdown,
    // a doc comment in source. Without it on both sides, a page explaining that the generated
    // index is `idx_comp_<slug>_parent` is read as documenting an API key prefix.
    const contexts = markdown
      ? [...scanned.matchAll(PARAGRAPH)]
      : [...scanned.matchAll(DOC_COMMENT)];
    for (const [position, context] of contexts.entries()) {
      // The block before counts as part of the context. Markdown introduces a format with a
      // heading or a sentence and then puts the value in its own fence, and a fence holds no
      // blank line so it is a paragraph of its own: judged alone, `## API key format` above it
      // says nothing about what follows.
      const introduced = (contexts[position - 1]?.[0] ?? "") + "\n" + context[0];
      if (!KEY_VOCABULARY.test(introduced)) continue;
      const patterns =
        rel === KEY_PREFIX_SOURCE
          ? [KEY_FORMAT_EXAMPLE, CONCRETE_KEY_EXAMPLE]
          : [KEY_FORMAT_EXAMPLE];
      for (const pattern of patterns) {
        for (const match of context[0].matchAll(pattern)) {
          // The capture, not the whole match: the concrete form takes its quotes with it.
          const start = context.index + match.index + match[0].indexOf(match[1]);
          if (!candidates.has(start)) {
            candidates.set(start, { match, explicitHeader: false });
          }
        }
      }
    }

    for (const [start, { match, explicitHeader }] of [...candidates].sort(
      (a, b) => a[0] - b[0]
    )) {
      const line = scanned.slice(0, start).split("\n").length;
      const token = match[1];
      // The exemption is digested from the whole matched example rather than from the line the
      // match starts on. An allowlisted third-party example that wraps after `Bearer` puts its
      // credential on the next line, so a line digest would cover the scheme and not the thing
      // being excused, and swapping in a wrong Nextly prefix would inherit the exemption while
      // other pages held the examined count above zero. `digestLine` collapses whitespace, so
      // wrapping the same example a different way still matches.
      //
      // Counted AFTER the exemption, so the population is the examples this actually judged: a
      // tree whose only remaining example was exempted must report a refusal, not silence.
      if (isExempt(rel, match[0])) continue;
      // "send a Bearer token" is prose about the scheme, not an example of a credential.
      if (!isCredential(token, explicitHeader)) continue;
      // A placeholder is not an example of the format, so it is neither judged nor counted.
      if (isPlaceholder(token)) continue;
      examined += 1;
      if (DOCUMENTED_PREFIX.exec(token)?.[0] === prefix) continue;
      findings.push({
        check: "documented-key-prefix",
        file: rel,
        line,
        message: `documents \`${match[0].trim()}\`; keys are issued with the prefix "${prefix}"`,
      });
      // The repair is recorded HERE, where the wrong example was found, rather
      // than searched for again by something else. A second pass would be a
      // second answer to "which tokens are key examples", and this one already
      // carries the exemptions, the file scope and the placeholder rules.
      //
      // Only a token that HAS a prefix is repairable: swapping one prefix for
      // another is a rewrite of what the example claims, while `Bearer abc123`
      // states no format and inventing one for it would be writing the
      // documentation rather than correcting it. Those stay findings.
      const documented = DOCUMENTED_PREFIX.exec(token)?.[0];
      if (repairs !== undefined && documented !== undefined) {
        repairs.push({ file: rel, start, from: documented, to: prefix });
      }
    }
  }

  // An absence check with an empty population is satisfied by everything. Reaching here having
  // judged no example means the docs moved, were renamed, or stopped using a syntax this
  // recognises, and every one of those should be looked at rather than reported as clean.
  if (examined === 0) {
    findings.push({
      check: "key-prefix-unexamined",
      file: "docs/",
      line: null,
      message:
        "no API key example was found to check, so this reported clean without examining anything",
    });
  }
}
