/**
 * The documentation audit: every sample collected, compiled, classified and
 * counted per page, with the basis it was judged against. Part of
 * `scripts/check-doc-samples.mjs`, whose CLI runs it.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  classifyDocDiagnostics,
  contextOnlyWorthRecording,
  inheritedNames,
  namesToRebuild,
  rebaseContextDiagnostics,
  unaccountedFor,
  withEarlierContext,
} from "./classify.mjs";
import { compile, suppressedByTheReaderRule } from "./compile.mjs";
import {
  CONCATENATION_ARTEFACT,
  IMPLICIT_ANY_PARAMETER,
  READER_OWNED_FILE,
  SUPPLIED_BY_THE_READER,
  clashingName,
  nameIn,
  originOf,
  pageOf,
} from "./diagnostics.mjs";
import { isModule } from "./parse.mjs";
import { ROOT, collectDocSamples, extensionFor } from "./samples.mjs";

export function auditBasis() {
  let pkg = "an unreadable nextly";
  try {
    pkg = `nextly ${String(JSON.parse(readFileSync(join(ROOT, "packages", "nextly", "package.json"), "utf-8")).version)}`;
  } catch {
    // Left as the unreadable wording: naming the version is the point, and
    // guessing one would be worse than admitting it could not be read.
  }
  return `the docs in this commit against ${pkg}`;
}

export async function auditDocs() {
  let all;
  try {
    all = collectDocSamples();
  } catch (err) {
    // A malformed page is a finding, not a reason to stop looking. Only an
    // unreadable tree is the latter.
    if (err.brokenFences) throw err;
    console.log(
      `docs: the tree is present but incomplete, so nothing was audited.\n  ${String(err.message ?? err)}`
    );
    return;
  }
  if (all === null) {
    console.log(
      "docs: the docs/ directory is not present, so nothing was audited. " +
        "Run `node scripts/fetch-docs.mjs` first."
    );
    return;
  }
  // Only modules are COMPILED, because a bare object literal parses as a block
  // with labels and reports syntax errors that say nothing about the API. But
  // every block is SEARCHED when asking what an earlier fence declared: a page
  // that introduces a value in a fence with no import of its own, and uses it
  // in the next one, is a documentation shape, and reading it as an undefined
  // name would put a finding on the page that a reader never meets.
  const samples = all.filter(s => isModule(s.code, extensionFor(s)));
  // Everything the gate ignores EXCEPT the reader's own files: those are kept
  // so the samples carrying them can be named unchecked rather than counted as
  // compiled clean.
  const AUDIT_IGNORES = SUPPLIED_BY_THE_READER.filter(
    re => re !== READER_OWNED_FILE && re !== IMPLICIT_ANY_PARAMETER
  );
  const firstPass = compile(samples, "docs", AUDIT_IGNORES);
  // Every diagnostic this audit decides not to charge a page for, in one place
  // and marked with the reason it was set aside.
  //
  // Three separate buckets used to escape the ratchet, and each was the same
  // defect: a class of diagnostic reported to the console and left out of the
  // fingerprint, so a NEW instance of it moved nothing the gate reads. Holding
  // them in one list is what stops a fourth joining them: nothing is set aside
  // without being recorded, so an escape has to be added deliberately rather
  // than by forgetting.
  const setAside = [];
  // Read straight after the compile it belongs to, before any later one
  // overwrites it.
  setAside.push(
    ...suppressedByTheReaderRule.map(d => ({
      mark: "suppressed",
      text: d.text,
    }))
  );
  const { continued: continuations } = await classifyDocDiagnostics({
    diagnostics: firstPass,
    samples: all,
  });

  // A continuation is only harmless if the block does nothing wrong with what
  // it inherited, and that cannot be known while the value is unresolved. Each
  // one is compiled again with the declarations it needs.
  const byOrigin = namesToRebuild(continuations);
  const rebuilt = [];
  // The names each rebuild was FOR, so a name that is still missing can be told
  // from an unrelated one the block simply gets wrong.
  const inheritedByOrigin = new Map();
  for (const [origin, names] of byOrigin) {
    const [file, idx] = origin.split("#");
    const sample = samples.find(
      s => s.file === file && s.index === Number.parseInt(idx, 10)
    );
    if (!sample) continue;
    const withContext = withEarlierContext(sample, names, all);
    if (withContext) {
      inheritedByOrigin.set(origin, names);
      rebuilt.push(withContext);
    }
  }

  // Fences that continue an example without repeating its imports. They are not
  // standalone modules, so nothing compiled them at all, and
  // `api-reference/direct-api.mdx` is full of them — one calling the legacy
  // `result.docs` shape this whole check exists to catch. Compiled with the
  // declarations they inherit, they say what they do with them.
  //
  // Only fences that actually use an earlier name qualify. A bare object
  // literal illustrating a shape inherits nothing and stays out, which is what
  // keeps this from compiling things that are not programs.
  const continuedWithoutImports = new Set();
  for (const sample of all) {
    if (isModule(sample.code, extensionFor(sample))) continue;
    const names = inheritedNames(sample, all);
    if (names.length === 0) continue;
    const withContext = withEarlierContext(sample, names, all);
    if (!withContext) continue;
    const origin = `${sample.file}#${String(sample.index)}`;
    continuedWithoutImports.add(origin);
    inheritedByOrigin.set(origin, names);
    rebuilt.push(withContext);
  }
  const fromContext = [];
  // A name the rebuild could not resolve. Being declared earlier was only ever
  // a proxy for being available, and the proxy can be wrong: an earlier fence
  // may declare the name inside a function, or a comment may merely mention
  // `const adapter`. When the declaration is present and the name is still
  // missing, the excuse was wrong and the finding is a reader's.
  const stillMissing = [];
  // Samples whose inherited declaration itself failed to resolve something, so
  // the value they were rebuilt around is still `any` and nothing they do with
  // it was really checked.
  const notReallyRebuilt = new Set();
  // Implicit `any` seen only inside a pasted block, which no other pass reads.
  const fromInheritedBlocks = [];
  if (rebuilt.length > 0) {
    // Read straight after this compile and before anything else runs one:
    // `compile` clears the module-level array on entry, so a suppression raised
    // while reconstructing context is only visible here. Taking the first
    // pass's copy alone left this whole pass unratcheted, which is where an
    // import-free continuation could acquire a suppressed diagnostic without
    // moving anything the gate reads.
    const contextDiagnostics = compile(rebuilt, "docs-context", AUDIT_IGNORES);
    setAside.push(
      ...suppressedByTheReaderRule.map(d => ({
        mark: "suppressed",
        text: d.text,
      }))
    );
    const {
      lines: rebased,
      unresolvedInContext,
      clashesFromPasting,
      implicitAnyInContext,
      contextOnly,
    } = rebaseContextDiagnostics({
      lines: contextDiagnostics,
      prependedByOrigin: new Map(
        rebuilt.map(s => [`${s.file}#${String(s.index)}`, s.prependedLines])
      ),
      pastedFromByOrigin: new Map(
        rebuilt.map(s => [`${s.file}#${String(s.index)}`, s.pastedFrom ?? []])
      ),
    });
    for (const origin of unresolvedInContext) notReallyRebuilt.add(origin);
    // Counted, but only the ones no compiled fence reported already: a
    // prepended MODULE was compiled on its own in the first pass, while an
    // import-free one was never compiled at all and this is the only place its
    // diagnostic appears. Matched on the message, since the location differs.
    const messageOf = line => line.split("  ").slice(1).join("  ");
    const seen = new Set(
      firstPass.filter(l => IMPLICIT_ANY_PARAMETER.test(l)).map(messageOf)
    );
    for (const line of implicitAnyInContext) {
      if (!seen.has(messageOf(line))) fromInheritedBlocks.push(line);
    }
    // Everything else the recompile said about a pasted declaration, set aside
    // by identity under the same rule. Only the origin used to come back: the
    // report named the sample unchecked and the line went nowhere, so a new
    // diagnostic in an inherited declaration moved no number the gate compares
    // and a fence could stop being checked while the baseline still passed.
    //
    // Deduped on the DECLARING fence and the message, not on the message alone.
    // These lines now carry the origin of the block that produced them, so a
    // repeat is a repeat about the same fence. Matching on message text across
    // the whole corpus would have thrown away a real diagnostic whenever any
    // other page happened to say `Cannot find name 'Foo'`, which is the same
    // mistake as ratcheting on counts rather than identities.
    //
    // Still a dedup rather than nothing: a pasted block that was itself a
    // module was compiled and judged on its own in the first pass, and a block
    // pasted into four continuations arrives four times here.
    setAside.push(
      ...contextOnlyWorthRecording({ contextOnly, firstPass }).map(text => ({
        mark: "context",
        text,
      }))
    );
    // Deduped against the first pass, because the recompile exists to surface
    // what could not be seen before, not to repeat what could. Except the
    // survivors above: their first-pass copy was filed as a continuation, so
    // dropping the rebuilt one as "already reported" would lose them entirely.
    const alreadyReported = new Set(firstPass);
    // Only the names the first pass EXCUSED. A sample can carry a genuine
    // undefined name beside a real continuation: the genuine one is already in
    // the actionable list, reappears here because the rebuild does not fix it,
    // and would be counted and printed a second time.
    const wasExcused = new Set(
      continuations.map(
        line => `${originOf(line)}\u0000${String(nameIn(line))}`
      )
    );
    for (const line of rebased) {
      if (nameIn(line) !== undefined) {
        const origin = originOf(line);
        const name = String(nameIn(line));
        const inherited = (inheritedByOrigin.get(origin) ?? []).includes(name);
        if (wasExcused.has(`${origin}\u0000${name}`)) {
          // The first pass claimed an earlier block declares this name. The
          // declaration is now present and the name is still missing, so the
          // claim was wrong and the finding is a reader's.
          stillMissing.push(line);
        } else if (inherited) {
          // A name this block was rebuilt FOR, still missing: the rebuild did
          // not reconstruct the page, so the sample is named unchecked rather
          // than charged with a defect it may not have.
          notReallyRebuilt.add(origin);
        } else {
          // Neither. The block simply uses a name nothing on the page defines,
          // which is a reader's finding wherever it appears. Deduped below,
          // because a module fence would have reported it in the first pass
          // too.
          if (!alreadyReported.has(line)) fromContext.push(line);
        }
        continue;
      }
      // A reader meets each fence on its own and never concatenates them, so a
      // name declared twice ACROSS blocks, or two blocks each carrying a
      // default export, is a property of the harness rather than of the page.
      //
      // A fence that declares the same name twice WITHIN ITSELF is a different
      // thing, and an import-free one has no first pass to have reported it, so
      // discarding every duplicate hid a malformed block entirely. Only the
      // names that also clashed in the pasted region are the harness's.
      if (CONCATENATION_ARTEFACT.test(line)) {
        const name = clashingName(line);
        const pasted =
          name === undefined ||
          clashesFromPasting.has(`${originOf(line)}\u0000${name}`);
        if (pasted) continue;
        if (!alreadyReported.has(line)) fromContext.push(line);
        continue;
      }
      if (!alreadyReported.has(line)) fromContext.push(line);
    }
  }

  // One classification over everything, so a diagnostic the recompile surfaced
  // is sorted by the same rules as the rest. Pushing them straight into the
  // actionable list turned an import of a package that is published but absent
  // here — already excused in the first pass — into a reader-facing finding.
  const {
    real,
    uninstalled,
    continued,
    unchecked,
    uncheckedSamples,
    readerFiles,
    readerNames,
    implicitAny,
    total: classified,
  } = await classifyDocDiagnostics({
    diagnostics: [...firstPass, ...fromContext],
    samples: all,
  });

  // The rest of what this audit sets aside, completed here so the report below
  // and the baseline both read one list. Two lists would drift, and the drift
  // would be a number in the console disagreeing with what the gate protects.
  setAside.push(
    // An implicit `any` on a parameter, from either pass. The strict setup
    // these samples compile under rejects one, so a sample newly adding
    // `function parse(value) {}` is a real regression an aggregate count could
    // not see.
    ...implicitAny.map(text => ({ mark: "implicit-any", text })),
    ...fromInheritedBlocks.map(text => ({ mark: "implicit-any", text })),
    // An import of a package that is published but not installed here. The
    // reader has it and this checkout does not, so the page is not charged.
    // TypeScript types everything reached through that import as `any` all the
    // same, so misspelling a package name removed a fence's checking while
    // moving no number: the fourth bucket to do exactly that.
    ...uninstalled.map(text => ({ mark: "uninstalled", text })),
    // An import of a file only the reader has. It is right not to charge the
    // page, since the file legitimately is not here. But the binding becomes
    // `any`, so everything reached through it stops being checked while the
    // fence still counts as compiled; recording which fences are in that state
    // is what stops one quietly joining them.
    ...readerFiles.map(text => ({ mark: "reader-file", text })),
    // Names the reader declares in their own project. Recorded by identity like
    // every other set-aside bucket, so a page cannot start mentioning a new one
    // unnoticed; what it no longer does is charge the page a finding.
    ...readerNames.map(text => ({ mark: "reader-name", text }))
  );

  // Nothing may be dropped on the floor. `real` is charged to a page, the
  // classifier's other buckets are set aside by identity, and `continued` is
  // recompiled and comes back through this same partition; a diagnostic in
  // none of them is one the gate cannot see, which is the shape of every
  // bucket that has escaped so far.
  //
  // EXACT, not "at least". Comparing against the whole of `setAside` counted
  // entries added before classification, the first pass's suppressions among
  // them, and that surplus could cover for a bucket left out of both sides. An
  // equality over the classifier's own output has nothing to hide behind.
  //
  // `unchecked` is not added: the classifier appends it to `real` before
  // returning, so counting it again would be the same surplus one line down.
  const missing = unaccountedFor({
    total: classified,
    real: real.length,
    continued: continued.length,
    readerFiles: readerFiles.length,
    readerNames: readerNames.length,
    uninstalled: uninstalled.length,
    implicitAny: implicitAny.length,
  });
  if (missing !== 0) {
    throw new Error(
      `doc samples: the classifier produced ${String(classified)} diagnostic(s) ` +
        `and ${String(classified - missing)} were accounted for. A bucket has ` +
        `to be charged to a page or recorded by identity, not just reported: ` +
        `the gate cannot see one that is neither.`
    );
  }

  // The survivors are actionable, and their first-pass copies stop counting as
  // continuations: the same page and the same name, whatever line each landed
  // on.
  const wrongExcuse = new Set(
    stillMissing.map(line => `${originOf(line)}\u0000${String(nameIn(line))}`)
  );
  real.push(...stillMissing);
  const stillContinued = continued.filter(
    line => !wrongExcuse.has(`${originOf(line)}\u0000${String(nameIn(line))}`)
  );
  for (const origin of notReallyRebuilt) uncheckedSamples.add(origin);

  const byFile = new Map();
  for (const line of real) {
    byFile.set(pageOf(line), [...(byFile.get(pageOf(line)) ?? []), line]);
  }
  console.log(
    `\ndocs, ${auditBasis()}: ` +
      `${String(samples.length + continuedWithoutImports.size)} of ` +
      `${String(all.length)} samples compiled ` +
      `(${String(continuedWithoutImports.size)} of them fences that continue an ` +
      `earlier one without repeating its imports).\n` +
      `  ${String(real.length)} diagnostic(s) a reader would hit, across ` +
      `${String(byFile.size)} page(s).\n` +
      (setAside.length > 0
        ? `  ${String(setAside.length)} were set aside and are ratcheted by ` +
          `identity rather than charged to a page: ` +
          `${[...new Set(setAside.map(d => `${d.mark} ${d.text.match(/error TS\d+/)?.[0] ?? "?"}`))].sort().join(", ")}. ` +
          `Nothing in a diagnostic proves it came from an ungenerated document ` +
          `field or a reader's own file, so this number is the size of that ` +
          `assumption.\n`
        : "") +
      `  ${String(uninstalled.length)} import a package that is published but ` +
      `not installed here, which a reader would have.\n` +
      `  ${String(stillContinued.length)} use a name an earlier block on the same ` +
      `page declares, which is a documentation shape rather than a wrong API.` +
      (unchecked.length > 0
        ? `\n  of those findings, ${String(unchecked.length)} could not be ` +
          `checked against the registry and are reported rather than excused.`
        : "") +
      (implicitAny.length + fromInheritedBlocks.length > 0
        ? `\n  ${String(implicitAny.length + fromInheritedBlocks.length)} leave a parameter implicitly ` +
          `\`any\`, which a reader's generated types answer for a document ` +
          `field and do not answer for a plain function.`
        : "") +
      (readerNames.length > 0
        ? `\n  ${String(readerNames.length)} name a type or component the reader ` +
          `declares, such as a generated Posts or their own Page, which no ` +
          `package here exports.`
        : "") +
      (readerFiles.length > 0
        ? `\n  ${String(readerFiles.length)} import a file the reader writes, ` +
          `such as ./collections/Posts, which is expected and is not a finding.`
        : "") +
      (uncheckedSamples.size > 0
        ? `\n  ${String(uncheckedSamples.size)} sample(s) had an import that ` +
          `did not resolve here, so the rest of those samples was not really ` +
          `checked: TypeScript types unresolved bindings as \`any\`.`
        : "")
  );
  // With the location, not just the message. These pages carry many fences
  // each, and several repeat the same mistake, so a bare list of messages
  // cannot be acted on without compiling every block again by hand — which
  // defeats the point of handing this to the monorepo. `#3:12` is the fourth
  // TypeScript fence on the page, line 12 within that fence.
  console.log("  locations read as #<TypeScript fence, from 0>:<line in it>");
  for (const [file, lines] of [...byFile].sort()) {
    console.log(`  ${file}`);
    for (const line of [...lines].sort()) {
      const [where, ...rest] = line.split("  ");
      const at = where.slice(where.indexOf("#"));
      console.log(`    ${at}  ${rest.join("  ")}`);
    }
  }

  // Returned as well as printed: the gate ratchets on exactly the findings this
  // report names, so a page cannot read clean here and fail there.
  return {
    byFile,
    // Every sample extracted, for the content keys the baseline holds findings
    // by and for saying where each one sits on its page now.
    samples: all,
    // Everything set aside, by identity, each carrying the reason. None of it
    // charges a page a finding; what it can no longer do is change unnoticed.
    setAside,
    coverage: {
      files: [...new Set(all.map(sample => sample.file))].sort(),
      samples: all.length,
      compiled: samples.length + continuedWithoutImports.size,
      // Per page as well as in total. Totals cancel: a change that loses a
      // fence on one page while adding one on another leaves `samples`
      // unmoved, and the page that went quiet is exactly the one nobody would
      // think to look at. Recorded per page, the loss has nowhere to hide.
      perPage: Object.fromEntries(
        [...new Set(all.map(sample => sample.file))].sort().map(file => [
          file,
          {
            samples: all.filter(sample => sample.file === file).length,
            // Compiled as well as extracted. A fence that stops QUALIFYING
            // for compilation is still extracted, so tracking only the
            // extracted count let a page quietly lose its checking while its
            // sample count stood still.
            compiled:
              samples.filter(sample => sample.file === file).length +
              [...continuedWithoutImports].filter(
                origin => origin.split("#")[0] === file
              ).length,
          },
        ])
      ),
    },
  };
}
