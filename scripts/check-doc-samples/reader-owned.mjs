/**
 * Deciding whether a missing name belongs to the reader rather than to this
 * repository.
 *
 * The name-level and block-level reader-ownership questions, the misspelled
 * export test, and the self-check that holds the workspace export sets to names
 * whose answer is known before any page is judged. Part of
 * `scripts/check-doc-samples.mjs`, which re-exports it.
 */

import { constructedInBlock, usedOnlyAsValue } from "./parse.mjs";
import { extensionFor } from "./samples.mjs";
import { workspaceExports, workspaceValueExports } from "./workspace.mjs";

/**
 * Was this name defined by an earlier block on the same page?
 *
 * Compiling each block on its own is what makes the API claims checkable, and
 * the cost is that a block picking up a variable the page declared above it
 * reports an undefined name. That is a documentation shape rather than a wrong
 * API, but only when the page really did declare it: treating every TS2304 as
 * a continuation would hide a genuine typo or a missing import, which is one of
 * the things this audit exists to find.
 */
/**
 * The block a diagnostic came from, asked whether the name is the reader's.
 *
 * A diagnostic whose block cannot be found keeps its finding. Two of the three
 * tests need the block to answer, so falling back to the name alone was the
 * PERMISSIVE direction, not the strict one it was described as: a constructed
 * name and a misspelled export would both have been set aside there.
 */
export function mentionIsReaderOwned(name, file, index, samples, exported) {
  const sample = samples.find(s => s.file === file && s.index === index);
  if (!sample) return false;
  return readerOwnedMention(name, sample.code, extensionFor(sample), exported);
}

export const readerOwnedName = (name, exported = workspaceExports()) =>
  /^[A-Z][A-Za-z0-9]*$/.test(name) && !exported.has(name);

/**
 * The export sets held to names whose answer is known, before any page is
 * judged. Each wrong answer is named.
 *
 * Here rather than in the script suite, because the sets are read from the
 * published declarations and CI runs that suite before the build; this gate
 * already refuses to start without one. A set that answered "exported" to
 * everything, or to nothing, fails a line below either way.
 */
export function workspaceSetProblems() {
  const published = [
    "Media",
    "Skeleton",
    // From a subpath, and kept out of the root barrel.
    "BuilderShell",
    // Entries whose output name does not mirror their source.
    "DocumentLockHolder",
    "FieldTypeCatalogEntry",
    "Hsv",
    "FIELD_TYPE_CATALOG",
    "WidgetResult",
  ];
  // The reader's own: `Users` is also an icon barrel's export, which a scan of
  // all source rather than the published entries picked up.
  const readers = ["Posts", "MyCollection", "Users"];
  const checks = [
    ...published.map(name => [`${name} is published`, !readerOwnedName(name)]),
    ...readers.map(name => [`${name} is the reader's`, readerOwnedName(name)]),
    // A type, and an interface, but no value.
    ["Media supplies no value", !workspaceValueExports().has("Media")],
    // Exported type-only over TanStack's runtime class.
    [
      "QueryClient supplies no value",
      !workspaceValueExports().has("QueryClient"),
    ],
    ["Skeleton supplies a value", workspaceValueExports().has("Skeleton")],
    [
      "BuilderShell supplies a value",
      workspaceValueExports().has("BuilderShell"),
    ],
    ...mentionChecks(),
  ];
  return checks.filter(([, holds]) => !holds).map(([what]) => what);
}

/** How a block's use of a name decides whose it is, against the real sets. */
function mentionChecks() {
  const owned = (name, code, extension = "ts") =>
    readerOwnedMention(name, code, extension);
  return [
    // A class the sample forgot to import, one of ours misspelled twice, and a
    // type-only export constructed: none is the reader's.
    [
      "new S3Client is a finding",
      !owned("S3Client", "const s = new S3Client({});"),
    ],
    [
      "NextlyEror is a finding",
      !owned("NextlyEror", "const e: NextlyEror = x;"),
    ],
    [
      "<Skelton /> is a finding",
      !owned("Skelton", "const s = <Skelton />;", "tsx"),
    ],
    [
      "new QueryClient is a finding",
      !owned("QueryClient", "const q = new QueryClient();"),
    ],
    ...["Posts", "Users", "Page", "Chart", "MyCollection"].map(name => [
      `${name} in collections is the reader's`,
      owned(name, `const c = { collections: [${name}] };`),
    ]),
    // `Media` needs a value no import here supplies, so as a value it is the
    // reader's collection; as a type it is importable, and a finding.
    [
      "Media in collections is the reader's",
      owned("Media", "const config = { collections: [Posts, Users, Media] };"),
    ],
    [
      "Media as a type is a finding",
      !owned("Media", "declare const m: Media;"),
    ],
    ["typeof Media is the reader's", owned("Media", "type X = typeof Media;")],
    [
      "<Skeleton /> is a finding",
      !owned("Skeleton", "const el = <Skeleton />;", "tsx"),
    ],
  ];
}

/**
 * The workspace's export sets as the reader-ownership questions take them:
 * every published name, and the value half. Read only when a question is not
 * handed its own sets, so those questions can be asked of a fixture without a
 * build.
 */
const workspaceSets = () => ({
  names: workspaceExports(),
  values: workspaceValueExports(),
});

/** Whether two names are the same but for one character. */
function withinOneEdit(a, b) {
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  if (long.length - short.length > 1) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < short.length && j < long.length) {
    if (short[i] === long[j]) {
      i += 1;
      j += 1;
      continue;
    }
    if (edits === 1) return false;
    edits += 1;
    if (short.length === long.length) i += 1;
    j += 1;
  }
  return true;
}

/**
 * Whether the name is one of ours with a character wrong.
 *
 * `NextlyEror` and `Skelton` are not names a reader declares, they are
 * `NextlyError` and `Skeleton` misspelled, and a rule that only asks whether
 * the workspace exports the name as written waves both through.
 *
 * Compared in lower case so a wrong capital counts as the same word, and a
 * difference of ONLY capitals is then excluded rather than reported: a reader's
 * generated `Users` sits one capital from an internal `users`, and calling that
 * a misspelling would charge the most ordinary reader-owned name there is.
 *
 * A difference at the END is excluded for the same reason, and it is the one
 * that matters most: a generated collection type is the PLURAL of a model this
 * workspace exports, so `Users` is one character from `User` and `Posts` one
 * from `Post`. Those two names are the whole point of the exemption. A
 * misspelling puts its wrong character in the middle, which is what separates
 * `NextlyEror` from `NextlyError` and `Skelton` from `Skeleton`.
 */
export function misspelledExport(name, exported = workspaceExports()) {
  const wanted = name.toLowerCase();
  for (const candidate of exported) {
    const other = candidate.toLowerCase();
    if (other === wanted) continue;
    if (!withinOneEdit(wanted, other)) continue;
    if (differsOnlyAtTheEnd(wanted, other)) continue;
    if (wanted.length < LONG_ENOUGH_TO_MISSPELL) continue;
    return true;
  }
  return false;
}

/**
 * How long a name has to be before one edit makes it a misspelling.
 *
 * One edit is a wide net over short names, and the net was catching the reader.
 * Measured against this workspace's own export set, with the case and suffix
 * exclusions already applied:
 *
 * ```
 * length 4   9 of 24 plausible component names collide
 * length 5   1 of 65
 * length 6+  0 of 20
 * ```
 *
 * `Host` from `POST`, `Cost`, `Past`, `Cart`, `Fork`, `Last`, `Tile`, `Star`
 * and `Tags` are all names a reader would give a component, and every one of
 * them was charged. The population changes character between four and five, so
 * that is where the bar sits.
 *
 * Length rather than a shared opening, which is what this first tried: a shared
 * opening also discards a typo made in the first few characters, so
 * `NNextlyError` read as the reader's. Length keeps those, because the reason
 * short names collide is that one edit reaches most of the alphabet from them,
 * not where in the word the edit falls.
 *
 * What remains is a five-letter name one edit from an export, `Watch` against
 * `Match`, which is 1 in 65 here and genuinely indistinguishable from a typo.
 */
const LONG_ENOUGH_TO_MISSPELL = 5;

/** Whether one name is the other with a character added at the end. */
function differsOnlyAtTheEnd(a, b) {
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  return long.length !== short.length && long.startsWith(short);
}

/**
 * Whether a missing name belongs to the reader, for the way this block used it.
 *
 * The name alone cannot answer it, in both directions.
 *
 * `Media` is exported as a type and never as a value, so it is the reader's in
 * `collections: [Posts, Users, Media]` and ours in `const m: Media`.
 *
 * And a name this workspace does not export is not the reader's just for that.
 * `new S3Client({})` asks for a runtime class, which is not a thing
 * `nextly generate:types` writes into a reader's project or a component they
 * author, so a sample using one has forgotten an import. `NextlyEror` is a name
 * of ours with a letter missing. Both were being set aside, which is the docs
 * gate accepting samples that are simply broken.
 *
 * What is still set aside, deliberately: a third-party VALUE used without `new`
 * and without an import, from a package no sample imports, such as `[S3Client]`
 * or `err instanceof ZodError`. Closing it needs one of two things, and both
 * were measured and cost more than the gap. Resolving what the corpus imports
 * reaches `next`, `next/navigation` and `next/image` and none of those three,
 * because `next/server` and the AWS and Zod packages are never imported here;
 * enumerating every installed package and subpath is neither cheap nor
 * hermetic. Requiring the corpus to introduce a name first charges `Users` in
 * `collections: [Posts, Users, Media]` while setting `Posts` aside, because
 * `Posts` happens to be imported on another page, and charges `<Chart />` as
 * well. A report that treats three names in one array differently is not one
 * anyone can act on.
 */
export function readerOwnedMention(name, code, extension, exported) {
  if (!/^[A-Z][A-Za-z0-9]*$/.test(name)) return false;
  // Asked before anything else, because it settles the question on its own:
  // whatever the workspace does or does not export, a constructed name has to
  // be a runtime class, and neither a generated type nor an authored component
  // is one.
  if (constructedInBlock(code, name, extension)) return false;
  // The workspace's sets only when none were given, and only here: the
  // question above settles a constructed name without them.
  const sets = exported ?? workspaceSets();
  if (sets.names.has(name)) {
    return !sets.values.has(name) && usedOnlyAsValue(code, name, extension);
  }
  return !misspelledExport(name, sets.names);
}
