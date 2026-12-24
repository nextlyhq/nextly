/**
 * The diagnostic patterns the gate and the audit read, and the helpers that
 * take a diagnostic line apart.
 *
 * What counts as an unresolved module, a reader-owned file, an implicit-any
 * parameter, a missing name in either spelling and a concatenation artefact;
 * the patterns the compile step drops as supplied by the reader; and the fence,
 * page and name a diagnostic line is about. Part of
 * `scripts/check-doc-samples.mjs`, which re-exports it.
 */

/**
 * The start of the diagnostic for a module that does not resolve. TS2307 is an
 * import that binds something; TS2882 is a side-effect import, `import "./x"`,
 * which TypeScript 7 checks by default (`noUncheckedSideEffectImports`) and
 * TypeScript 5 let through silently. One unresolved module either way, and
 * either leaves the sample unchecked: a side-effect import binds no names but
 * can load global or module augmentations, so the rest of the sample was
 * checked against types it never received.
 */
const CANNOT_FIND_MODULE =
  "error TS(?:2307: Cannot find module|2882: Cannot find module or type declarations for side-effect import of) ";

/**
 * A file the sample quotes and the reader writes: ./collections/Posts, or the
 * same reached through the `@/` alias a Next.js app sets up.
 *
 * Named on its own because the gate and the audit want different things from
 * it. The gate drops it: those files are expected to be absent. The audit keeps
 * it long enough to mark the sample UNCHECKED, because TypeScript types the
 * bindings from an unresolved module as `any`, so a wrong call through them
 * produces no diagnostic and the sample reads as clean while never having been
 * read at all — which is what the audit already says about unresolved packages.
 */
export const READER_OWNED_FILE = new RegExp(
  `${CANNOT_FIND_MODULE}'(?:\\.{1,2}|@)/`
);

/**
 * A callback parameter left implicit because the value it maps over is untyped.
 *
 * The GATE ignores it: document fields are `unknown` until `nextly
 * generate:types` has run in the reader's project, so `posts.map((post) => …)`
 * over an untyped result reports this and a reader never sees it.
 *
 * The AUDIT does not, because the same code covers a plain
 * `function parse(value) {}`, which has nothing to do with generated types and
 * does fail for a reader on the strict setup these pages advertise. Nothing in
 * the diagnostic distinguishes the two, so the audit counts them on their own
 * line instead of guessing — the same answer it gives everywhere else it cannot
 * settle a question.
 */
export const IMPLICIT_ANY_PARAMETER =
  /error TS7006: Parameter '.*' implicitly has an 'any' type/;

export const SUPPLIED_BY_THE_READER = [
  READER_OWNED_FILE,
  // Document fields are `unknown` until `nextly generate:types` has run,
  // which happens in the reader's project, not here. Everything below is
  // that one cause wearing different error codes: `unknown` assigned into
  // JSX, `unknown` narrowed to `{}` by a truthiness check, and a callback
  // parameter left implicit because the value it maps over is untyped.
  //
  // None of these can hide a wrong API. A property this package does not
  // have is TS2339 against a NAMED type, an arity mistake is TS2554, and a
  // wrong option shape is TS2322 against a named type; the checker's own
  // test pins that by feeding it `result.docs` and requiring a failure.
  /error TS(?:2322: Type 'unknown' is not assignable|18046: '.*' is of type 'unknown')/,
  /error TS2339: Property '.*' does not exist on type '\{\}'/,
  IMPLICIT_ANY_PARAMETER,
];

/** An import this compilation could not resolve. */
export const UNRESOLVED_IMPORT = new RegExp(`${CANNOT_FIND_MODULE}'([^']+)'`);

/**
 * An undefined name, which may or may not be a defect. TS2552 is the same
 * diagnostic with a spelling suggestion added, so it is read the same way:
 * TypeScript 7 finds a lookalike far more often (`MyCollection` gets "Did you
 * mean 'HTMLCollection'?"), and reading TS2304 alone set a reader's own name
 * aside or charged it by whether the compiler found one.
 */
export const MISSING_NAME = /error TS(?:2304|2552): Cannot find name '([^']+)'/;

/**
 * A shorthand property with nothing in scope to fill it.
 *
 * `{ Page }` is the same missing name as `Page`, and TypeScript reports it as
 * TS18004 rather than TS2304. Reading only TS2304 meant the same reader-owned
 * name was charged or set aside according to the punctuation around it.
 */
export const MISSING_SHORTHAND =
  /error TS18004: No value exists in scope for the shorthand property '([^']+)'/;

/**
 * Rebuild a continuation block with the declarations it depends on.
 *
 * Checking that an earlier block declared the name is enough to know the
 * sample is not broken, and not enough to check what it does with it. A later
 * fence calling `adapter.connectTypo()` reports only that `adapter` is
 * undefined; with `adapter` unresolved TypeScript cannot say the member is
 * wrong, so suppressing the missing name suppressed the defect too.
 *
 * So the sample is compiled again with the earlier blocks that declare the
 * names it is missing, in page order. Only those blocks: prepending a whole
 * page would introduce duplicate declarations and report them as defects of
 * their own. The prepended line count is returned so diagnostics can be
 * reported against the reader's line numbers rather than the harness's.
 */
/**
 * Errors only this harness can produce, by joining blocks a reader reads apart.
 *
 * TS2300 is a duplicate identifier, TS2451 is a redeclared block-scoped
 * variable, and TS2528 is a second default export. All three require two blocks
 * in one file, which only happens here: a page that declares `const posts`
 * twice is showing the same example twice, and a reader meets each fence on its
 * own.
 */
export const CONCATENATION_ARTEFACT = /error TS(?:2300|2451|2528):/;

/**
 * Move a context recompile's diagnostics back onto the reader's page.
 *
 * The recompiled file is the sample with earlier declarations pasted above it,
 * so its line numbers are the harness's, not the reader's, and everything above
 * the sample belongs to a block that was already compiled and judged on its
 * own. Reporting those a second time counts one defect twice and points at the
 * wrong fence.
 *
 * A diagnostic the first pass already reported is dropped for the same reason:
 * the recompile exists to surface what could not be seen before, not to repeat
 * what could.
 *
 * One thing in the prepended region is not merely a repeat, and comes back
 * named: an import that did not resolve. The declaration a sample inherited can
 * itself depend on a still-earlier fence — fence 0 imports `createAdapter`,
 * fence 1 declares `const adapter = createAdapter()`, fence 2 calls
 * `adapter.connectTypo()` — and only the nearest declaring fence is pasted in.
 * `adapter` is then typed `any`, the bad member call reports nothing, and the
 * sample reads as checked when nothing in it was read. The origins are returned
 * so the audit can name those samples unchecked, which is what it already says
 * about every other unresolved import.
 */
/** The identifier a duplicate-declaration diagnostic is about. */
export const clashingName = line =>
  line.match(/error TS(?:2300|2451|2528): [^']*'([^']+)'/)?.[1];

/** The page and the name a diagnostic is about: `page.mdx#3` and `adapter`. */
export const originOf = line => line.split("  ")[0].split(":")[0];

/**
 * The name a diagnostic says is missing, in either spelling.
 *
 * `Page` reports as TS2304 and `{ Page }` as TS18004, and every question asked
 * of a missing name downstream is the same question. Asking it in one place is
 * what stops the two drifting: the classifier learned the shorthand first, then
 * the rebuild, while the survivor pass below still read TS2304 alone, so a
 * rebased shorthand was dropped as already-reported and its continuation stayed
 * excused without ever being recompiled.
 */
export const nameIn = line =>
  line.match(MISSING_NAME)?.[1] ?? line.match(MISSING_SHORTHAND)?.[1];

/**
 * The page a diagnostic belongs to, for grouping and for the baseline's keys.
 *
 * Through `originOf`, which already answers `?` for a diagnostic the compiler
 * could not attribute to a fence. Splitting the raw line on `#` instead handed
 * back the WHOLE message for that shape, because it contains no `#`: the page
 * key became a diagnostic, and the gate then reported an error message as a
 * page over its allowance, with no baseline entry anyone could write for it.
 */
export const pageOf = line => {
  const at = originOf(line);
  return at.includes("#") ? at.split("#")[0] : at;
};
