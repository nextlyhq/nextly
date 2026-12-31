/**
 * Restoring the files a template ships under another name, merged into
 * what the project already has: managed blocks, missing lines, and guides
 * that include each other.
 */

import path from "path";

import fs from "fs-extra";

import { bundledSkillsVersionOrNull } from "../../generators/agent-skills";
import { packageVersion } from "../../lib/package-version";
import type { PackageManager } from "../../types";
import { binaryRunner, scriptRunner } from "../package-manager-commands";

import { applyPlaceholders } from "./placeholders";

/**
 * Files a template stores under one name and a project must receive under another, as
 * `[shipped, inProject]`.
 *
 * Two unrelated reasons converge on the same mechanism, which is why there is one table rather
 * than a rename per case:
 *
 * `.gitignore` — npm removes it from every tarball it packs, always, and with no way to opt out;
 * a `files` entry does not bring it back. A template storing it under its real name therefore
 * keeps it in a checkout — which is what `--local-template` reads, and what everyone working on
 * this repository uses — and loses it in the published CLI, which is what every user runs. The
 * consequence is not cosmetic: a scaffold writes a real `.env`, so the first `git add .` in a new
 * project commits it.
 *
 * `AGENTS.md` / `CLAUDE.md` — a coding agent reads these as instructions for whatever directory
 * it finds them in. Stored under their real names they are live instructions for THIS repository,
 * so an agent maintaining the template would follow scaffold guidance — an unresolved
 * `{{databaseDialect}}` and commands meant for a generated standalone app — instead of the
 * monorepo's own. The suffix keeps the source inert until it reaches a project.
 *
 * Storing a file under a name the tool restores on copy is what `create-next-app` and
 * `create-vite` do, for the first of those reasons.
 */
/**
 * How a restored file combines with one the project ALREADY has at that name.
 *
 * Scaffolding does not always start from an empty directory: the installer targets the current
 * directory, and it offers "ignore files and continue" on a non-empty one. So the destination can
 * hold a `.gitignore` the developer wrote, or an `AGENTS.md` full of their own notes. Replacing
 * either destroys work that the tool has no claim on — and for the guide it would also break the
 * promise the guide itself makes, that anything outside its managed block is preserved.
 *
 * Every strategy therefore keeps what is already there and adds only what the scaffold
 * contributes. None of them can remove a line the developer wrote.
 */
type MergeStrategy = "managed-block" | "append-missing-lines";

/**
 * What to do when the destination name is a link rather than a regular file.
 *
 * The two cases are opposite, and treating them alike is what makes this a per-entry choice:
 *
 * - `preserve` — writing through the link would edit its referent, which may be a shared file
 *   outside the project. The developer arranged the link deliberately; leave it and skip.
 * - `materialize` — git does NOT follow a symlinked `.gitignore` at all (it reads the link, not
 *   its target), so preserving one means the scaffold's patterns never take effect. Measured:
 *   with `.gitignore` a symlink to a file containing `.env*`, `git check-ignore -v .env` reports
 *   no match; as a regular file it matches. Since a scaffold writes a real `.env`, preserving the
 *   link would leave it committable — the exact failure this table exists to prevent. So the link
 *   is replaced by a regular file carrying its former contents plus the scaffold's, and the
 *   referent is left untouched.
 */
type LinkPolicy = "preserve" | "materialize";

/**
 * Files a template stores under one name and a project must receive under another.
 *
 * Two unrelated reasons converge on the same mechanism, which is why there is one table rather
 * than a rename per case:
 *
 * `.gitignore` — npm removes it from every tarball it packs, always, and with no way to opt out;
 * a `files` entry does not bring it back. A template storing it under its real name therefore
 * keeps it in a checkout — which is what `--local-template` reads, and what everyone working on
 * this repository uses — and loses it in the published CLI, which is what every user runs. The
 * consequence is not cosmetic: a scaffold writes a real `.env`, so the first `git add .` in a new
 * project commits it.
 *
 * `AGENTS.md` / `CLAUDE.md` — a coding agent reads these as instructions for whatever directory
 * it finds them in. Stored under their real names they are live instructions for THIS repository,
 * so an agent maintaining the template would follow scaffold guidance — an unresolved
 * `{{databaseDialect}}` and commands meant for a generated standalone app — instead of the
 * monorepo's own. The suffix keeps the source inert until it reaches a project.
 *
 * Storing a file under a name the tool restores on copy is what `create-next-app` and
 * `create-vite` do, for the first of those reasons.
 */
const RENAMED_ON_COPY: ReadonlyArray<{
  readonly shipped: string;
  readonly inProject: string;
  readonly merge: MergeStrategy;
  readonly onLink: LinkPolicy;
}> = [
  // Line-wise, because an ignore file is a set of patterns: the developer's entries stay and the
  // scaffold's missing ones are added, so `.env` ends up ignored either way.
  {
    shipped: "gitignore",
    inProject: ".gitignore",
    merge: "append-missing-lines",
    onLink: "materialize",
  },
  // The guide carries its content inside a managed block, which is exactly the region a
  // regeneration is allowed to replace.
  {
    shipped: "AGENTS.md.template",
    inProject: "AGENTS.md",
    merge: "managed-block",
    onLink: "preserve",
  },
  // One line pointing at the guide. If a project already points there, nothing to add; if it has
  // its own instructions, they keep them and gain the pointer.
  {
    shipped: "CLAUDE.md.template",
    inProject: "CLAUDE.md",
    merge: "append-missing-lines",
    onLink: "preserve",
  },
];

/** Delimits the region of a guide that a regeneration owns. */
const MANAGED_START = "<!-- nextly:managed:start -->";

const MANAGED_END = "<!-- nextly:managed:end -->";

/**
 * Replace the managed region of `existing` with the one `incoming` carries, leaving every line
 * outside it untouched.
 *
 * When `existing` has no managed region — a guide the developer wrote themselves — the block is
 * APPENDED rather than substituted for the file. Their instructions are the ones an agent should
 * read first, and the scaffold's are additional context rather than a correction.
 *
 * An unterminated region (a start marker with no end) is treated as absent. Splicing to the end of
 * the file would be the alternative, and it would delete everything the developer wrote after the
 * marker on the strength of a typo.
 */
function mergeManagedBlock(existing: string, incoming: string): string {
  const block = extractManagedBlock(incoming);
  const region = findManagedRegion(existing);

  if (!region) return `${existing.trimEnd()}\n\n${block}\n`;
  return existing.slice(0, region.start) + block + existing.slice(region.end);
}

/** Blank a matched region, preserving length and newlines so indices still line up. */
function blankRegion(match: string): string {
  return match.replace(/[^\n]/g, " ");
}

/**
 * `text` with fenced code blocks blanked out.
 *
 * Used by the MARKER scan, which must keep reading HTML comments: the managed markers ARE HTML
 * comments, so blanking those would blind it to every real region. A marker documented inside a
 * fence is the only form of example it can encounter, because HTML comments do not nest.
 */
function withoutFencedExamples(text: string): string {
  return text.replace(
    /^[ \t]*(```|~~~)[\s\S]*?^[ \t]*\1[^\n]*$/gm,
    blankRegion
  );
}

/**
 * `text` with everything that is not an ACTIVE instruction blanked out.
 *
 * Used by the include/pointer scan, which asks a different question from the marker scan and
 * therefore needs a different answer. An `@AGENTS.md` is only an include when the file's reader
 * would act on it, so three forms must not count:
 *
 * - inside a fenced block — an example of what a pointer looks like;
 * - inside an HTML comment — commented out, deliberately inert;
 * - inside an inline code span — quoted while being discussed in prose.
 *
 * HTML comments are safe to blank HERE precisely because this scan never looks for the managed
 * markers, which are themselves HTML comments.
 */
function withoutInactiveText(text: string): string {
  return withoutFencedExamples(text)
    .replace(/<!--[\s\S]*?-->/g, blankRegion)
    .replace(/`[^`\n]*`/g, blankRegion);
}

/**
 * The bounds of the LAST self-contained marker pair in `text`, or null when there is none.
 *
 * Searching from the END, and requiring the end marker to follow the start it is paired with, is
 * what keeps an unmatched marker from swallowing content. `indexOf` on each marker independently
 * pairs the FIRST start with the FIRST end, so a file carrying a stray start marker — from a
 * hand-edit, or from a previous run that appended a block below one — would have every
 * developer-written line between the two replaced on the next merge.
 *
 * Taking the last pair rather than the first also means a re-run updates the block it appended
 * previously, instead of walking further up the file each time.
 */
function findManagedRegion(
  text: string
): { start: number; end: number } | null {
  // A pair is COMPLETE when an END follows a START with no other START between them; an
  // intervening START means the first was never terminated. The region a regeneration owns is the
  // LAST complete pair, and every marker outside it is the developer's own text.
  //
  // Stated structurally rather than as "the first" or "the last" occurrence of either marker,
  // because a guide can hold an unmatched marker in any position — before the block, after it, or
  // with no partner at all — and each arrangement sends occurrence-based arithmetic to a
  // different wrong region.
  const scan = withoutFencedExamples(text);
  let cursor = 0;
  let found: { start: number; end: number } | null = null;

  for (;;) {
    const startIndex = scan.indexOf(MANAGED_START, cursor);
    if (startIndex === -1) return found;

    const after = startIndex + MANAGED_START.length;
    const endIndex = scan.indexOf(MANAGED_END, after);
    if (endIndex === -1) return found;

    const nextStart = scan.indexOf(MANAGED_START, after);
    if (nextStart !== -1 && nextStart < endIndex) {
      // Unterminated: another block opens before this one closes. Leave it to the developer and
      // keep looking from the inner start.
      cursor = nextStart;
      continue;
    }

    found = { start: startIndex, end: endIndex + MANAGED_END.length };
    cursor = found.end;
  }
}

/**
 * The managed region of `incoming`, or the whole of it when it carries no markers.
 *
 * Taking the region rather than the file keeps a merge from nesting one block inside another if a
 * template ever wraps its guide in a preamble.
 */
function extractManagedBlock(incoming: string): string {
  const start = incoming.indexOf(MANAGED_START);
  const end = incoming.indexOf(MANAGED_END);
  if (start === -1 || end === -1 || end < start) return incoming.trim();
  return incoming.slice(start, end + MANAGED_END.length);
}

/**
 * Append the lines of `incoming` that `existing` does not already contain, in order.
 *
 * TRAILING whitespace is ignored when comparing and LEADING whitespace is not, because that is
 * what git does with an ignore pattern: it strips trailing spaces unless escaped, and treats a
 * leading space as part of the pattern. So a file containing ` .env*` does NOT ignore `.env`
 * (`git check-ignore -v .env` reports no match), and treating it as equal to `.env*` would skip
 * adding the pattern that actually works — leaving the scaffold's real `.env` committable.
 *
 * Blank lines are dropped so a re-run cannot accumulate separators.
 *
 * The scaffold's lines go FIRST, and for `.gitignore` that is the whole point rather than a
 * cosmetic choice: git applies the LAST matching pattern, so appending `.env*` after a
 * deliberate `!/.env` would silently re-ignore a file the developer had un-ignored. Placing the
 * defaults above leaves every existing rule able to override them, which is the precedence a
 * developer editing their own file expects.
 */
function appendMissingLines(existing: string, incoming: string): string {
  const key = (line: string): string => line.replace(/\s+$/, "");
  // Lines inside a fenced example are text ABOUT the file, not lines of it — a guide showing
  // `@AGENTS.md` in a code block has not installed the pointer.
  const have = new Set(withoutInactiveText(existing).split("\n").map(key));
  const missing = incoming
    .split("\n")
    .filter(line => line.trim() !== "" && !have.has(key(line)));

  if (missing.length === 0) return existing;

  // A UTF-8 BOM is only a BOM at byte zero. Prepending in front of one moves it into the middle
  // of the file, where git stops stripping it and it becomes part of the developer's first
  // pattern instead — so the BOM stays put and the scaffold's lines go after it.
  const bom = existing.startsWith("\ufeff") ? "\ufeff" : "";
  const body = existing.slice(bom.length);

  // Only leading NEWLINES are dropped. `trimStart()` would take leading spaces too, and a leading
  // space is part of a git ignore pattern — it would rewrite the developer's first rule.
  return `${bom}${missing.join("\n")}\n\n${body.replace(/^\n+/, "")}`;
}

/**
 * The command tokens, which belong to the GUIDES rather than to the scaffold as a whole.
 *
 * Kept out of the map the recursive pass uses. That pass walks every file in the target, and when
 * scaffolding over an existing project the target contains the developer's files — one of which
 * may legitimately hold a literal `{{runCommand}}`, in its own template or its documentation.
 * Rendering these globally would rewrite that text.
 *
 * Only the two AGENTS.md templates use them, and those files are rendered during the
 * restore, so scoping costs nothing.
 *
 * `packageManager` is REQUIRED on the copy options, so there is no default to fall back to and
 * no path on which a guide can ship a literal `{{runCommand}}` in its command list. Widening it
 * here would reintroduce exactly that, silently, by emitting npm commands into a Yarn project.
 */
function guidePlaceholders(
  packageManager: PackageManager
): Record<string, string> {
  return {
    "{{runCommand}}": scriptRunner(packageManager),
    "{{execCommand}}": binaryRunner(packageManager),
    // The release whose tag publishes the skills this CLI bundles, for the
    // guide's command that adds or restores them. Not the release the skills
    // were checked against, whose tag may carry no user skills at all.
    "{{skillsTag}}": packageVersion(),
    // The release the skills at that tag declare, which the guide requires the
    // project to run before it offers that command. "unknown" is never a
    // version, so a copy without a readable bundle offers no restore.
    "{{skillsVersion}}": bundledSkillsVersionOrNull() ?? "unknown",
  };
}

/**
 * Whether `incoming` is a pointer whose target resolves to `destination` itself.
 *
 * `@name` in an instruction file is an include. If the named file resolves to the file the
 * pointer is being written into, the result imports itself — an agent following it goes in a
 * circle instead of reaching a guide.
 *
 * Compared by RESOLVED path, because the case that produces this is a symlink: the two names
 * differ while denoting one file. A target that cannot be resolved answers true as well — a
 * dangling pointer installs nothing, so writing it has no upside to weigh against the risk.
 */
/**
 * How many include hops the cycle check will follow.
 *
 * Termination is bounded HERE rather than by the visited key, because the key answers a
 * different question: which arrivals are distinct. A directory symlink pointing back into the
 * project (`loop -> .`) makes the lexical directory grow without bound, so no key built from it
 * is finite — and a key made finite by canonicalising the directory collapses aliases whose
 * relative includes genuinely differ. One key cannot be both, so the hop count carries
 * termination on its own.
 *
 * Generous against real projects: an instruction file including another that includes another
 * is already unusual, and this allows far deeper. A graph that exceeds it is pathological, and
 * the conservative answer for a pathological graph is the one this returns.
 */
const MAX_INCLUDE_HOPS = 64;

async function pointsAtItself(
  targetDir: string,
  destination: string,
  incoming: string
): Promise<boolean> {
  // Nothing to trace when the incoming content includes nothing — the common case, and it must
  // not pay for a filesystem call it cannot use.
  // Depth is carried because an unresolvable name means two different things depending on where
  // it sits. At depth 0 it is the pointer this function is deciding whether to write, and a
  // pointer at nothing installs nothing. Deeper, it is a file the DEVELOPER included from a file
  // they own, and a dead end there says nothing about whether any path returns here.
  // Each entry carries the DIRECTORY its include was written in, because an `@name` is relative
  // to the file containing it. A nested `rules/team.md` holding `@../CLAUDE.md` means the sibling
  // of `rules/`, not of the project root, and rebasing every hop against `targetDir` resolves a
  // different file — which then reads as a dead end and lets a real cycle be written.
  const queue = includeTargets(incoming).map(name => ({
    name,
    depth: 0,
    from: targetDir,
  }));
  if (queue.length === 0) return false;

  const self = await fs.realpath(destination).catch(() => destination);

  // Breadth-first over the whole include graph, not one hop. The chain that closes a cycle can
  // run through files this tool never writes — `AGENTS.md` includes `RULES.md`, `RULES.md`
  // includes the absent `CLAUDE.md` — and every file in it belongs to the developer, so its
  // length is not something the scaffolder gets to bound.
  const visited = new Set<string>();

  let hops = 0;

  while (queue.length > 0) {
    // Exceeding the bound means the graph is pathological rather than merely deep. Answering
    // TRUE declines to write the pointer, which is the conservative direction: a guide that is
    // one hop further away costs a click, while a pointer that closes a cycle sends an agent in
    // circles.
    if (++hops > MAX_INCLUDE_HOPS) return true;

    const { name, depth, from } = queue.shift()!;
    const targetPath = path.resolve(from, name);

    // Reaching the file being written closes the loop, whether directly or through a chain.
    if (targetPath === destination) return true;

    const resolved = await fs.realpath(targetPath).catch(() => null);

    // ONE identity for a visited node, and it is the RESOLVED path where there is one. A
    // directory symlink pointing back into the project makes every expansion produce a new
    // spelling of one file — `loop/AGENTS.md`, `loop/loop/AGENTS.md` — which a lexical key never
    // collapses, so the queue never empties and the scaffold hangs.
    //
    // Keeping a lexical key ALONGSIDE it is what broke: on Linux a resolved path equals its
    // lexical one, so a node marked lexically was then seen as already-resolved and skipped
    // before its contents were ever read — no includes expanded, no cycle found. On macOS the
    // temporary directory resolves through `/private`, so the two never collided and the defect
    // was invisible locally. Two keys for one question, disagreeing per platform.
    // The identity of a visited node is the file AND the directory it was reached from, because
    // that pair — not the file alone — determines the edges it emits. A relative `@../CLAUDE.md`
    // resolves from the containing directory, so one file reached through two symlink aliases in
    // different directories points at two different targets; keying on the referent alone skips
    // the second alias before those edges are ever expanded.
    //
    // It still terminates. The symlink loop this guards against produces endless LEXICAL
    // spellings of one file, but only finitely many (file, directory) pairs — the directory set
    // is bounded by the real tree, which the spellings are not.
    // Identity is the resolved file paired with the LEXICAL directory it was reached from,
    // because that directory is what `path.resolve` uses for the node's outgoing edges. Two
    // aliases of one file in different directories emit different edges and must stay distinct,
    // and canonicalising the directory collapses exactly the case that matters: with
    // `alias -> ../shared-dir`, the alias arrival's `..` reaches this project while the real
    // directory's `..` does not.
    //
    // A lexical pair is not finite on its own — `loop -> .` grows `loop/loop/...` forever — so
    // termination is a separate concern, bounded by hop count below rather than by folding two
    // questions into one key. Three keys were tried before this: the referent alone (missed
    // aliases), the lexical pair (unbounded), and the canonical pair (collapsed aliases). Each
    // traded one property for the other because one key was answering both.
    const identity = `${resolved ?? targetPath}\u0000${path.dirname(targetPath)}`;
    if (visited.has(identity)) continue;
    visited.add(identity);

    if (resolved === null) {
      // A DIRECT target that does not resolve means the pointer would install nothing, so there
      // is no upside to weigh against the target appearing later. A deeper one is an ordinary
      // dead end in the developer's own graph: it cannot be the destination, because the
      // destination is a path being written, so it cannot close a cycle. Treating it as one
      // deletes a guide that nothing points back to.
      if (depth === 0) return true;
      continue;
    }
    if (resolved === self) return true;

    const contents = await fs.readFile(targetPath, "utf-8").catch(() => null);
    if (contents !== null) {
      queue.push(
        ...includeTargets(contents).map(next => ({
          name: next,
          depth: depth + 1,
          from: path.dirname(targetPath),
        }))
      );
    }
  }

  return false;
}

/**
 * The files an instruction file INCLUDES, from its `@name` lines.
 *
 * Fenced examples are excluded for the same reason the pointer scan excludes them: a guide
 * showing what an include looks like has not made one.
 */
function includeTargets(text: string): string[] {
  return withoutInactiveText(text)
    .split("\n")
    .map(line => line.trim())
    .filter(line => line.startsWith("@") && line.length > 1)
    .map(line => line.slice(1));
}

/**
 * Give the project the real names for the files the templates ship renamed, without overwriting
 * anything the project already has at those names.
 *
 * Each entry is a no-op when the template does not carry that file, so a template without an
 * ignore file or without a guide is not given an empty one it never asked for.
 *
 * Runs BEFORE the recursive placeholder pass: the shipped suffix is not a text extension, so a
 * guide renamed afterwards would keep its `{{databaseDialect}}` unresolved. When merging into a
 * developer's file the incoming text is rendered HERE instead, because that later pass rewrites
 * whole files — it would substitute a `{{databaseDialect}}` occurring in the developer's own
 * prose, breaking the promise that text outside the managed block is left alone. A file this
 * function merged into is therefore already complete and is excluded from that pass.
 *
 * @param placeholders - substitutions to render into merged content
 * @returns project-relative names this function merged into, for the caller to skip later
 */
export async function restoreShippedNames(
  targetDir: string,
  placeholders: Record<string, string>,
  packageManager: PackageManager
): Promise<Set<string>> {
  const merged = new Set<string>();
  // The restored files are the only ones that may contain command tokens, so they are the only
  // ones rendered with them.
  const forGuides = { ...placeholders, ...guidePlaceholders(packageManager) };

  for (const { shipped, inProject, merge, onLink } of RENAMED_ON_COPY) {
    const from = path.join(targetDir, shipped);
    if (!(await fs.pathExists(from))) continue;

    const to = path.join(targetDir, inProject);

    // `lstat` describes the link itself; `pathExists` follows it and answers about the target. A
    // dangling link is therefore "absent" to `pathExists` while still occupying the name, and a
    // link to a real file reads as an ordinary destination.
    const destination = await fs.lstat(to).catch(() => null);

    if (!destination) {
      // The same self-pointer check the merge path makes. A DANGLING `AGENTS.md -> CLAUDE.md`
      // leaves this branch reachable — `lstat` on `CLAUDE.md` finds nothing, so there is no
      // destination — and moving the pointer in makes that link live, pointing at the file just
      // written. The result imports itself.
      if (
        await pointsAtItself(
          targetDir,
          to,
          applyPlaceholders(await fs.readFile(from, "utf-8"), forGuides)
        )
      ) {
        await fs.remove(from);
        merged.add(inProject);
        continue;
      }
      await fs.move(from, to);
      // Rendered here rather than left to the recursive pass, which no longer carries the
      // command tokens. Recorded as done so that pass does not read it again.
      await fs.writeFile(
        to,
        applyPlaceholders(await fs.readFile(to, "utf-8"), forGuides),
        "utf-8"
      );
      merged.add(inProject);
      continue;
    }

    // Writing through a link edits whatever it points at. The arrangement that makes this
    // concrete is the common `CLAUDE.md -> AGENTS.md`: merging the pointer would append
    // `@AGENTS.md` INTO the guide that was just merged, and a link pointing outside the project
    // would let a scaffold modify a file elsewhere on the machine entirely. Measured — the write
    // lands on the target and leaves the link in place, so nothing in the project directory shows
    // that it happened.
    //
    // A HARD link is the same hazard `lstat` cannot see through: it reports a regular file,
    // because that is exactly what a hard link is. `nlink` is what separates them, an ordinary
    // file having one directory entry. Checked alongside rather than instead of the symlink test
    // — a file can only be one of the two, so neither subsumes the other. Same reasoning and the
    // same pair of checks as `writeScaffoldNpmrc`.
    //
    // Skipping means the project keeps whatever that file already says and does not receive the
    // guide. That is the right trade: the developer arranged the link deliberately, and silently
    // editing a file the project shares with something else is not this tool's decision.
    if (destination.isSymbolicLink() || destination.nlink > 1) {
      if (onLink === "materialize") {
        // Read THROUGH the link for its content, then unlink and write a regular file in its
        // place. The referent keeps whatever it held; only this project's entry stops being a
        // link, which is what git requires for the patterns to apply at all.
        // Read through the link for its content, distinguishing the two ways that can fail.
        // A DANGLING link has no referent, so there are no rules to carry and materializing
        // over it is exactly right — that is the case `lstat` selected this branch for. Any
        // other failure means a referent exists and could not be read (permissions, an
        // unexpected target type, a transient I/O error); treating that as empty would DISCARD
        // the developer's rules while reporting success, so it propagates and leaves the link
        // untouched.
        const existing = await fs
          .readFile(to, "utf-8")
          .catch((error: unknown) => {
            if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return "";
            throw error;
          });
        const incoming = await fs.readFile(from, "utf-8");
        await fs.remove(to);
        await fs.writeFile(
          to,
          appendMissingLines(
            existing,
            applyPlaceholders(incoming, placeholders)
          ),
          "utf-8"
        );
        await fs.remove(from);
        merged.add(inProject);
        continue;
      }
      await fs.remove(from);
      // Recorded as untouchable, not merely un-merged. The recursive placeholder pass treats a
      // HARD link as an ordinary file — `readdir`'s Dirent reports `isFile()` for it, unlike a
      // symlink — so without this it would render `{{databaseDialect}}` through the shared inode
      // and modify a file outside the project after the merge had carefully declined to.
      merged.add(inProject);
      continue;
    }

    // The destination is the developer's file. Combine into it, then drop the shipped copy so the
    // project is not left carrying both names.
    const [existing, incoming] = await Promise.all([
      fs.readFile(to, "utf-8"),
      fs.readFile(from, "utf-8"),
    ]);
    const rendered = applyPlaceholders(incoming, forGuides);
    const combined =
      merge === "managed-block"
        ? mergeManagedBlock(existing, rendered)
        : appendMissingLines(existing, rendered);

    // A pointer that resolves back to this file makes the guide import itself. The arrangement
    // is the REVERSE link — `AGENTS.md -> CLAUDE.md` — where the guide entry is skipped as a
    // link and this entry would then add `@AGENTS.md` to the very file `AGENTS.md` resolves to.
    if (await pointsAtItself(targetDir, to, incoming)) {
      await fs.remove(from);
      merged.add(inProject);
      continue;
    }

    await fs.writeFile(to, combined, "utf-8");
    await fs.remove(from);
    merged.add(inProject);
  }

  return merged;
}
