/**
 * Sorting a compile's diagnostics into findings and set-aside buckets, and
 * rebuilding a continuation fence with the earlier fences it depends on.
 *
 * The classifier, the context a continuation is recompiled with, the rebasing
 * of that recompile's diagnostics, and the accounting that every diagnostic
 * lands in exactly one bucket. Part of `scripts/check-doc-samples.mjs`, which
 * re-exports it.
 */

import {
  CONCATENATION_ARTEFACT,
  IMPLICIT_ANY_PARAMETER,
  READER_OWNED_FILE,
  UNRESOLVED_IMPORT,
  clashingName,
  nameIn,
} from "./diagnostics.mjs";
import { declaredNamesIn, declaredValuesIn, declaresName } from "./parse.mjs";
import { mentionIsReaderOwned } from "./reader-owned.mjs";
import { extensionFor } from "./samples.mjs";
import {
  exportsMapAnswers,
  packageOf,
  subpathOf,
  workspaceManifest,
} from "./workspace.mjs";

export function declaredEarlier(name, file, index, samples) {
  return samples.some(
    s =>
      s.file === file &&
      s.index < index &&
      declaresName(s.code, name, extensionFor(s))
  );
}

export function inheritedNames(sample, samples) {
  // A continuation carries the example forward: it declares or assigns
  // something of its own. A bare expression does not, and `radio({ ... })` on a
  // field-catalogue page is a shape being illustrated, not a program a reader
  // pastes — it only looked like a continuation because it happens to mention
  // `option`, which an earlier fence imported. Compiling those reported the
  // page as full of undefined names it never claimed to define.
  const earlier = samples.filter(
    s => s.file === sample.file && s.index < sample.index
  );
  const carriesForward =
    /^\s*(?:const|let|var|function|class)\s|^[^\n=]*\s=\s(?!=)/m.test(
      sample.code
    );
  if (!carriesForward) {
    // A fence that only calls or awaits still continues the page when what it
    // calls is a value an earlier fence built: `await nextly.logout()` and the
    // sorting and populate calls on the Direct API reference are exactly that,
    // and nothing compiled them, so changing one to a method that does not
    // exist produced no diagnostic at all.
    //
    // Only a declared VALUE counts, never an imported name. That is what keeps
    // `radio({ ... })` on the field catalogue out: it mentions `option`, which
    // an earlier fence imported, and is a shape being illustrated rather than a
    // program a reader pastes.
    const values = earlier.flatMap(s =>
      declaredValuesIn(s.code, extensionFor(s))
    );
    const callsOne = values.some(name =>
      new RegExp(
        `\\b${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*[.(]`
      ).test(sample.code)
    );
    if (!callsOne) return [];
  }
  const declared = new Set(
    earlier.flatMap(s => declaredNamesIn(s.code, extensionFor(s)))
  );
  const used = new Set(
    [...sample.code.matchAll(/[A-Za-z_$][\w$]*/g)].map(m => m[0])
  );
  const own = new Set(declaredNamesIn(sample.code, extensionFor(sample)));
  return [...declared].filter(n => used.has(n) && !own.has(n));
}

export function withEarlierContext(sample, missingNames, samples) {
  // The nearest declaring block per name, not every block that happens to
  // declare it. Pulling in several copies of the same declaration manufactures
  // duplicate-identifier errors that belong to this harness and to nobody's
  // page.
  const earlier = samples
    .filter(s => s.file === sample.file && s.index < sample.index)
    .sort((a, b) => b.index - a.index);
  // The closure, not just the nearest block per name. Fence A imports a type,
  // B declares a value using it, C uses that value: pasting only B left A's
  // binding missing, B's value became `any`, and everything C did with it went
  // unchecked while C was labelled merely unresolved. Following what each
  // chosen block itself needs closes that.
  //
  // Bounded by what some earlier fence actually declares, so chasing a name
  // cannot wander into keywords, property names or the reader's own
  // identifiers — a fence is pulled in only when the page really does define
  // what it is being pulled in for.
  const declaredEarlierOnThePage = new Set(
    earlier.flatMap(s => declaredNamesIn(s.code, extensionFor(s)))
  );
  const chosen = new Map();
  const wanted = [...missingNames];
  const asked = new Set();
  while (wanted.length > 0) {
    const name = wanted.pop();
    if (asked.has(name)) continue;
    asked.add(name);
    const nearest = earlier.find(s =>
      declaredEarlier(name, s.file, s.index + 1, [s])
    );
    if (!nearest || chosen.has(nearest.index)) continue;
    chosen.set(nearest.index, nearest);
    const own = new Set(declaredNamesIn(nearest.code, extensionFor(nearest)));
    for (const m of nearest.code.matchAll(/[A-Za-z_$][\w$]*/g)) {
      const used = m[0];
      if (!own.has(used) && declaredEarlierOnThePage.has(used)) {
        wanted.push(used);
      }
    }
  }
  const needed = [...chosen.values()].sort((a, b) => a.index - b.index);
  if (needed.length === 0) return null;
  const prefix = needed.map(s => s.code).join("\n\n");
  // Which fence each prepended line came from, as line ranges over the prefix.
  // A diagnostic landing up there is about one of these blocks, and without
  // this the only thing known about it is that it was not the reader's fence,
  // which is not enough to report it against anything.
  //
  // The join puts one blank line between blocks, so each block advances the
  // cursor by its own line count plus that separator.
  const pastedFrom = [];
  let cursor = 1;
  for (const block of needed) {
    const lines = block.code.split("\n").length;
    pastedFrom.push({
      origin: `${block.file}#${String(block.index)}`,
      from: cursor,
      to: cursor + lines - 1,
    });
    cursor += lines + 1;
  }
  return {
    ...sample,
    code: `${prefix}\n\n${sample.code}`,
    prependedLines: prefix.split("\n").length + 1,
    pastedFrom,
  };
}

export async function classifyDocDiagnostics({
  diagnostics,
  samples,
  exported,
}) {
  const uninstalled = [];
  const continued = [];
  const real = [];
  const unchecked = [];
  // Imports of the reader's own files. Not findings, but the sample they sit in
  // was not really checked either.
  const readerFiles = [];
  // Implicit `any` on a parameter: a reader's generated types may or may not
  // answer it, and nothing in the diagnostic says which.
  const implicitAny = [];
  // Names the reader declares in their own project, which nothing here can.
  const readerNames = [];
  // A sample whose import did not resolve was not really checked: TypeScript
  // types the unresolved bindings as `any`, so a wrong call through them
  // produces no diagnostic at all. Counting such a sample as clean overstates
  // the audit, so the whole sample is named as unchecked instead.
  const uncheckedSamples = new Set();
  for (const line of diagnostics) {
    const missing = line.match(UNRESOLVED_IMPORT);
    if (missing) {
      // A file the reader writes. Neither the compiler nor the registry can see
      // it, so it is not a finding, but the rest of that sample was read
      // through bindings TypeScript had to type as `any`.
      if (READER_OWNED_FILE.test(line)) {
        readerFiles.push(line);
        uncheckedSamples.add(line.split("  ")[0].split(":")[0]);
        continue;
      }
      // Decided from this checkout alone. This used to ask the npm registry
      // whether a reader would have the package, and the answer changed the
      // COUNT: `true` and `null` excused a diagnostic, `false` gated it. A
      // network call is not a fact about a commit — the same tree scored 35
      // here and 37 in CI, because `next`'s manifest is large enough to time
      // out locally while CI fetched it. A gate whose verdict depends on the
      // weather is not a gate.
      //
      // So: a package THIS WORKSPACE publishes is judged by its own exports
      // map, which is the case that matters, because a subpath this commit
      // does not publish is a broken example a reader would hit today.
      // Anything else is a dependency a reader's project has and this checkout
      // may not, and the sample is reported unchecked rather than counted.
      //
      // The cost is that a misspelled third-party package name is no longer
      // gated. That is worth a reproducible verdict, and the sample still shows
      // up as unchecked rather than passing silently.
      const origin = line.split("  ")[0].split(":")[0];
      const published = workspaceManifest(packageOf(missing[1]));
      if (published) {
        if (exportsMapAnswers(published.exports, subpathOf(missing[1]))) {
          // Declared here and still unresolved: the tree is not built the way
          // this expects, which is about the checkout and not about the page.
          unchecked.push(line);
          uncheckedSamples.add(origin);
        } else {
          real.push(line);
        }
      } else {
        uninstalled.push(line);
        uncheckedSamples.add(origin);
      }
      continue;
    }
    if (IMPLICIT_ANY_PARAMETER.test(line)) {
      implicitAny.push(line);
      continue;
    }
    // Both spellings of the same question: a name the block uses and nothing
    // here defines. `{ Page }` reports as TS18004 and `Page` as TS2304, and
    // they get the same answer.
    const name = nameIn(line);
    if (name !== undefined) {
      const [file, idx] = line.split("  ")[0].split("#");
      const index = Number.parseInt(idx, 10);
      if (declaredEarlier(name, file, index, samples)) continued.push(line);
      else if (mentionIsReaderOwned(name, file, index, samples, exported))
        readerNames.push(line);
      else real.push(line);
      continue;
    }
    real.push(line);
  }
  // The summary says unknown answers are counted as findings. They were being
  // put in their own list and printed nowhere, so the code contradicted it.
  real.push(...unchecked);
  return {
    real,
    uninstalled,
    continued,
    unchecked,
    uncheckedSamples,
    readerFiles,
    readerNames,
    implicitAny,
    // Every diagnostic that came in, so a caller can prove it kept them all.
    // The buckets above are a partition, and the audit's job is to record each
    // one somewhere the ratchet can see. Four times a bucket was reported to
    // the console and left out of the baseline, and each fix enumerated the
    // buckets it knew about, which is why a fifth kept being available. A count
    // the caller can check does not depend on anybody remembering.
    total: diagnostics.length,
  };
}

export function rebaseContextDiagnostics({
  lines,
  prependedByOrigin,
  pastedFromByOrigin = new Map(),
}) {
  const out = [];
  const unresolvedInContext = new Set();
  // Names that clash because a declaration was PASTED IN. A clash the fence
  // already had with itself is the page's own defect and is reported.
  const clashesFromPasting = new Set();
  // The lines those names came from, kept so the partition below can be counted
  // rather than trusted: two clashes on one name collapse into a single set
  // entry, and a set cannot say how many lines it consumed.
  const artefacts = [];
  // An implicit `any` on a parameter of an INHERITED block. It says nothing
  // about whether the rebuild worked, so it must not make the sample unchecked,
  // and it is still a diagnostic somebody should see.
  const implicitAnyInContext = [];
  // Diagnostics about the pasted region that this construction did not invent.
  // The origin alone used to come back and the line was dropped, which named
  // the sample unchecked in the report and put nothing anywhere the gate reads.
  const contextOnly = [];
  for (const line of lines) {
    const [where, ...rest] = line.split("  ");
    const cut = where.lastIndexOf(":");
    const origin = cut === -1 ? where : where.slice(0, cut);
    const prepended = prependedByOrigin.get(origin);
    if (prepended === undefined) {
      out.push(line);
      continue;
    }
    const lineNo = Number.parseInt(where.slice(cut + 1), 10);
    if (!Number.isFinite(lineNo) || lineNo <= prepended) {
      // An import that did not resolve, and a name that is still missing. Both
      // leave the inherited value typed `any`, which is the state that makes
      // the rebuild worthless; only the first was being caught. The pasted
      // declaration can depend on a still-earlier fence — fence 0 defines
      // `createAdapter`, fence 1 declares `const adapter = createAdapter()` —
      // and only the nearest one is pasted, so the failure is a missing NAME
      // rather than a missing module. The duplicate-identifier errors this
      // construction invents are not a reason to distrust anything.
      // ANYTHING but an artefact this construction invents. An unresolved
      // import and a missing name both leave the inherited value typed `any`;
      // a SYNTAX error in the pasted fence is worse, because `compile()` then
      // drops the whole rebuilt file from its semantic pass and the block's
      // own code is never read at all. Enumerating error codes missed that
      // third one, so the rule is the complement instead.
      if (CONCATENATION_ARTEFACT.test(line)) {
        artefacts.push(line);
        const name = clashingName(line);
        if (name) clashesFromPasting.add(`${origin}\u0000${name}`);
      } else if (IMPLICIT_ANY_PARAMETER.test(line)) {
        implicitAnyInContext.push(line);
      } else {
        unresolvedInContext.add(origin);
        // Reported against the block that produced it, at that block's own line
        // number, which is the same line it would carry had the block been
        // compiled alone. Charging it to the fence that merely inherited the
        // declaration points a reader at code that is not the problem, and
        // leaves the diagnostic with an identity no other pass can match.
        const source = (pastedFromByOrigin.get(origin) ?? []).find(
          range => lineNo >= range.from && lineNo <= range.to
        );
        contextOnly.push(
          source
            ? `${source.origin}:${String(lineNo - source.from + 1)}  ${rest.join("  ")}`
            : line
        );
      }
      continue;
    }
    out.push(`${origin}:${String(lineNo - prepended)}  ${rest.join("  ")}`);
  }
  // Every line in, exactly once out. This partition runs BEFORE the classifier,
  // so the conservation check the classifier's own output is held to cannot see
  // it: a line dropped here was never in the total that check compares. That is
  // how the origin-only branch above hid a real diagnostic behind a sample the
  // report merely called unchecked.
  //
  // EXACT, not "at least", for the same reason as the one downstream: a bucket
  // added later is caught by the equality breaking rather than by anybody
  // remembering to extend a list.
  const partitioned =
    out.length +
    artefacts.length +
    implicitAnyInContext.length +
    contextOnly.length;
  if (partitioned !== lines.length) {
    throw new Error(
      `doc samples: the context recompile produced ${String(lines.length)} ` +
        `diagnostic(s) and ${String(partitioned)} were partitioned. One is ` +
        `going nowhere, and nothing downstream can see a line this pass drops.`
    );
  }
  return {
    lines: out,
    unresolvedInContext,
    clashesFromPasting,
    // The artefact lines themselves, not only the names taken from them, so the
    // four-way partition can be counted from outside as well as inside. An
    // invariant only its own function can check is one nobody else can hold it
    // to when a fifth bucket is added.
    artefacts,
    implicitAnyInContext,
    contextOnly,
  };
}

/**
 * What this audit compared, in one line.
 *
 * The documentation is fetched from the monorepo's `main` while this site pins
 * an exact `nextly`, and the two move independently: an API documented after
 * the pinned release reads here as a defect, and one removed after it can read
 * clean. Pinning the docs to the release would settle that and would also
 * change what a visitor reads on /docs, which is a decision about the site
 * rather than about this checker. So the report states its own basis, and a
 * finding can be weighed against it.
 */
/**
 * The context-only diagnostics a recompile is the first pass to see.
 *
 * Deduped on the DECLARING fence and the message, which is what an identity is,
 * rather than on the message alone. These lines carry the origin of the block
 * that produced them, so a repeat is a repeat about the same fence. Matching on
 * message text across the whole corpus threw away a real diagnostic whenever any
 * other page happened to say `Cannot find name 'Foo'`, which is ratcheting on
 * counts rather than on identities, one level down.
 *
 * Still a dedup rather than nothing: a pasted block that was itself a module was
 * compiled and judged on its own in the first pass, and a block pasted into four
 * continuations arrives here four times.
 */
export function contextOnlyWorthRecording({ contextOnly, firstPass }) {
  // The whole rebased line: page, fence, LINE NUMBER and message.
  //
  // Not the baseline identity, which drops the line number on purpose so a
  // finding that moves down a fence stays the same finding. Used as a dedup key
  // that is wrong in both directions: `docs/a.mdx#1` and `docs/elsewhere.mdx#1`
  // become one diagnostic, and one fence saying `Cannot find name 'Foo'` on two
  // lines becomes one occurrence, while the fingerprint downstream counts
  // occurrences. A second identical error would then move nothing.
  //
  // The line numbers do match across the two passes: a pasted block is its own
  // code verbatim, and these lines have already been rebased onto it, so the
  // location a first-pass compile reported is the location this one reports.
  const reportedAlready = new Set(firstPass);
  const seen = new Set();
  const worth = [];
  for (const line of contextOnly) {
    if (reportedAlready.has(line) || seen.has(line)) continue;
    seen.add(line);
    worth.push(line);
  }
  return worth;
}

/**
 * Report on the documentation without gating on it.
 *
 * Never fails the run. These pages come from the monorepo and are overwritten
 * on the next fetch, so a red here would be a red this repository cannot clear,
 * and a check that cannot be cleared teaches people to ignore it.
 */
/**
 * How many diagnostics the classifier produced that nobody kept.
 *
 * Zero is the only acceptable answer: `real` is charged to a page, the other
 * buckets are set aside by identity, and `continued` comes back through this
 * same partition after its recompile. Anything else is a class of diagnostic
 * the gate cannot see, which is the shape of every bucket that has escaped.
 *
 * `unchecked` is deliberately not a term: the classifier appends it to `real`
 * before returning, so counting it again would inflate the sum and let a
 * missing bucket hide behind the surplus. That is the same mistake as comparing
 * against the whole set-aside list, which carries entries added before
 * classification.
 */
/**
 * The names each continuation has to be recompiled with, by the block it came
 * from.
 *
 * Both spellings of a missing name, because a continuation is excused on the
 * strength of being rebuilt. Reading only TS2304 here excused a shorthand
 * continuation without ever recompiling it, so whatever the pasted declaration
 * would have revealed stayed behind an unresolved `any` while the audit
 * reported the block as handled.
 */
export function namesToRebuild(continuations) {
  const byOrigin = new Map();
  for (const line of continuations) {
    const origin = line.split("  ")[0].split(":")[0];
    const name = nameIn(line);
    if (name) byOrigin.set(origin, [...(byOrigin.get(origin) ?? []), name]);
  }
  return byOrigin;
}

export function unaccountedFor({
  total,
  real,
  continued,
  readerFiles,
  readerNames,
  uninstalled,
  implicitAny,
}) {
  return (
    total -
    (real + continued + readerFiles + readerNames + uninstalled + implicitAny)
  );
}
