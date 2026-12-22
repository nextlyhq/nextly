/**
 * Parsing one sample and reading what it declares and how it uses a name.
 *
 * Whether a sample is a module a reader could paste, the parse every other
 * question starts from, the names and values a sample declares, and whether a
 * name is used only as a value or constructed in the block. Part of
 * `scripts/check-doc-samples.mjs`, which re-exports it.
 */

import { parseSource, walk } from "@nextlyhq/module-specifiers/parse-source";

import { topLevelOnly } from "../top-level-text.mjs";

/**
 * A whole module a reader could paste, rather than a shape being illustrated.
 *
 * Matches the keyword alone rather than a whole single-line statement: a
 * sample whose import list wraps is still a module, and requiring
 * `import ... from` on one line quietly excused several from compilation.
 *
 * ANY export makes it a module, not only a re-export. A page that splits an
 * example across fences ends with `export default defineConfig({...})` on its
 * own, and ten fences in the current tree do exactly that. Requiring a `from`
 * filed all ten as fragments, so the API mistakes inside them were never read;
 * the missing name they open with is what the continuation pass is for.
 *
 * Asked of the compiler, then widened by the two cases the compiler answers
 * "no" to and this gate still wants compiled. Each is named with the reason it
 * is asked separately, so the next addition has to state one too.
 */
export const isModule = (code, extension = "tsx") => {
  const parsed = parseSample(code, extension);
  // What makes TypeScript compile a file as a module: an import or export
  // declaration, `import.meta`, `import x = require("…")` or `export =`. Top-level
  // `await` alone does not, so the parser's own "has module syntax", which
  // counts it, is not this question: it called sixty Direct API fragments
  // modules. `import A = N.M` aliases a namespace rather than loading anything,
  // and is not one either.
  if (hasModuleIndicator(parsed)) return true;

  // A call to `require` or to `import`, anywhere in the tree. Both load a
  // package exactly as a declaration does, and a fence opening
  // `const crypto = require("crypto")` is a program a reader runs; requiring
  // ESM syntax filed those as fragments so nothing compiled them. TypeScript
  // does not call a CommonJS file an external module, so this is asked
  // separately rather than left to the indicator.
  //
  // From the tree rather than from the text, because the text cannot tell a
  // call from a mention: `// dynamically import("nextly")` in a comment, or
  // `"import(x)"` in a string, made a fragment look like a module and had the
  // audit compile a block it deliberately excludes. A property access named
  // `require` or `import` is not a load either, and is not an identifier call.
  let loads = false;
  walk(parsed.program, node => {
    if (loads) return false;
    if (
      node.type === "ImportExpression" ||
      (node.type === "CallExpression" &&
        node.callee.type === "Identifier" &&
        node.callee.name === "require")
    ) {
      loads = true;
      return false;
    }
    return true;
  });
  if (loads) return true;

  // A fence whose only module syntax is `export as namespace X` stays a
  // fragment, deliberately.
  //
  // It reads like a hole: the fence is never compiled, so nothing in it is
  // checked. It is not one. A fence that is not compiled still counts in its
  // page's `samples`, and coverage is ratcheted per page in BOTH directions, so
  // adding one fails the gate with `samples was 1, now 2` until somebody
  // rewrites the baseline. Measured, by adding such a fence to a page and
  // running the gate with this branch absent.
  //
  // Compiling it instead would cost more than it returns. The syntax belongs to
  // a declaration file, and this harness cannot check one: `compileOnce` runs
  // with `skipLibCheck`, under which a `.d.ts` body reports NOTHING — measured,
  // a `.d.ts` declaring a field of a nonexistent type is silent while the same
  // text as `.ts` reports TS2304. It also appends `export {}` to every sample,
  // which makes a namespace-only declaration file valid and erases the one
  // error a reader would meet. So compiling one would raise coverage while
  // checking nothing, which is the defect this gate already has filed against
  // `require()` fences.
  //
  // Doing it properly means a second program for declaration samples, with its
  // own options and no appended export. Worth building when a page has one; no
  // page does.
  return false;
};

/**
 * Does this block declare that name?
 *
 * One implementation, used by both the question above and by
 * `inheritedNames()`. They were two regexes with different ideas of what counts,
 * and the difference was a defect: `declaredNamesIn` learned binding patterns
 * while this one still wanted an identifier straight after `const`, so a fence
 * declaring `const { nextly } = ...` was recognised as the source of `nextly`
 * and then not found when the rebuild went looking for it. The continuation was
 * never compiled.
 */
export function declaresName(code, name, extension = "tsx") {
  if (declaredNamesIn(code, extension).includes(name)) return true;
  // An arrow or method bound without a declaration keyword: `handler: (req) =>`
  // in an object literal, or a property assignment. Not something
  // `declaredNamesIn` collects, because it is not a declaration, but a later
  // fence using the name is still continuing the page rather than inventing it.
  // At the top level only. The pattern used to match anywhere, so a handler
  // bound INSIDE a function body — `init(ctx) { const handler = (req) => ... }`
  // — was recorded as though the next fence could see it. The context compile
  // still reported the name missing, but the fence had no first-pass
  // diagnostic to contradict, so it was filed as merely unchecked and an
  // undefined reference escaped the report.
  //
  // Depth is counted rather than parsed: a brace inside a string or a comment
  // would mislead it, and the failure direction of that is to consider a
  // top-level binding nested and report a name the page really does define,
  // which the continuation pass then has to explain. Wrong in the loud
  // direction rather than the quiet one.
  const binding = new RegExp(`\\b${name}\\s*[:=]\\s*(?:async\\s*)?\\(`, "s");
  let depth = 0;
  for (const line of code.split("\n")) {
    if (depth === 0 && binding.test(line)) return true;
    for (const ch of line) {
      if (ch === "{" || ch === "(") depth += 1;
      else if (ch === "}" || ch === ")") depth = Math.max(0, depth - 1);
    }
  }
  return false;
}

/**
 * The names a fence declares, so a later fence can be seen to inherit them.
 *
 * Deliberately shallow: a declaration nested inside a function is not in scope
 * for the next fence, and reading one as if it were is how a missing name gets
 * excused. Anything this misses shows up as a name still missing after the
 * rebuild, which is reported rather than swallowed.
 */
/**
 * A sample parsed under the grammar its extension names: the parser's whole
 * result, `program` and `module` (its import and export record).
 *
 * A sample that does not parse is a program with no statements. Documentation
 * holds fragments that are not programs, a `{ ... }` placeholder or a partial
 * snippet, and the parser answers those with nothing at all rather than a
 * partial tree. Nothing is lost by it here: across the 72 fences of the docs
 * that do not parse, the compiler's recovering parser found no import and no
 * module syntax either. The one place a sample is parsed.
 */
export function parseSample(source, extension = "tsx") {
  try {
    return parseSource(source, `sample.${extension}`);
  } catch {
    return UNPARSED;
  }
}

/** What a sample that does not parse declares, imports and loads: nothing. */
export const UNPARSED = Object.freeze({
  program: { type: "Program", body: [] },
  module: { staticImports: [], staticExports: [], importMetas: [] },
});

/** Whether a parsed sample has what makes TypeScript compile it as a module. */
function hasModuleIndicator({ program, module }) {
  if (
    module.staticImports.length > 0 ||
    module.staticExports.length > 0 ||
    module.importMetas.length > 0
  ) {
    return true;
  }
  return program.body.some(
    statement =>
      (statement.type === "TSImportEqualsDeclaration" &&
        statement.moduleReference.type === "TSExternalModuleReference") ||
      statement.type === "TSExportAssignment"
  );
}

/**
 * The import declarations a source actually has, read under the grammar the
 * compiler will use for it.
 *
 * The two grammars disagree before they agree: `const id = <T>(x: T) => x;` is
 * a generic arrow in `.ts` and an unclosed element in `.tsx`, and parsing a
 * `.ts` sample as TSX produces a recovery tree that can drop every import after
 * it. The fence still compiles, because compilation uses the right extension,
 * so the names simply went missing and a later fence using one was reported as
 * undefined rather than rebuilt with its context.
 */
function importsIn(source, extension) {
  return parseSample(source, extension).program.body.filter(
    statement => statement.type === "ImportDeclaration"
  );
}

export function declaredNamesIn(source, extension = "tsx") {
  const parsed = parseSample(source, extension);
  // From the program's own top-level statements when the sample parses, which
  // is exact: what reading the text has to infer about strings, regular
  // expressions, JSX text and comments, the parse has already decided. Only a
  // fence that is not a program falls back to the text.
  const declared =
    parsed === UNPARSED
      ? namesInText(source, NAME_KEYWORDS)
      : programDeclarations(parsed.program).flatMap(entry => entry.names);
  // Imports come from the PARSE, not from a pattern over the text. They cannot
  // be read from the top-level view either: an import clause opens a brace, so
  // masking by depth erases the middle of `import {\n  defineConfig,\n} from
  // "nextly"` and a later fence using the name reads as undefined. Reading the
  // raw text instead recorded an `import { ghost } from "pkg"` written inside a
  // block comment or a template literal as a real binding, which then excused a
  // fence that used `ghost` as a continuation of a page that never bound it. A
  // parser has neither problem: a comment produces no statement, and a wrapped
  // clause is one statement however it is laid out.
  // Default, namespace and named bindings alike: each specifier's local name.
  const imported = importsIn(source, extension).flatMap(statement =>
    statement.specifiers.map(specifier => specifier.local.name)
  );
  return [...new Set([...declared, ...imported].filter(Boolean))];
}

/**
 * What each top-level statement of a parsed sample declares: `{ names, value }`,
 * `value` saying whether those names can supply a value. An `export` is read
 * through to the declaration it carries. The kinds are the ones a declaration
 * keyword introduces: `const`, `let`, `var`, `function` and `class` declare
 * values, and `interface`, `type` and `enum` declare names only.
 */
function programDeclarations(program) {
  return program.body
    .map(statement =>
      statement.type.startsWith("Export") ? statement.declaration : statement
    )
    .map(
      declaration => declaration && DECLARES[declaration.type]?.(declaration)
    )
    .filter(Boolean);
}

/** A declaration with one `id`, which a default export can leave out. */
function namedDeclaration(value) {
  return declaration => ({
    names: declaration.id ? [declaration.id.name] : [],
    value,
  });
}

const DECLARES = {
  VariableDeclaration: declaration => ({
    names: declaration.declarations.flatMap(declarator =>
      boundNames(declarator.id)
    ),
    value: true,
  }),
  FunctionDeclaration: namedDeclaration(true),
  TSDeclareFunction: namedDeclaration(true),
  ClassDeclaration: namedDeclaration(true),
  TSInterfaceDeclaration: namedDeclaration(false),
  TSTypeAliasDeclaration: namedDeclaration(false),
  TSEnumDeclaration: namedDeclaration(false),
};

/**
 * The names a binding binds, through any depth of pattern: `{ a, b: c, d = 1,
 * ...rest }` binds a, c, d and rest, the key in `b: c` being no binding.
 */
function boundNames(binding) {
  const children = PATTERN_CHILDREN[binding.type];
  return children ? children(binding).flatMap(boundNames) : [binding.name];
}

const PATTERN_CHILDREN = {
  ObjectPattern: pattern =>
    pattern.properties.map(property =>
      property.type === "RestElement" ? property : property.value
    ),
  ArrayPattern: pattern => pattern.elements.filter(Boolean),
  AssignmentPattern: pattern => [pattern.left],
  RestElement: pattern => [pattern.argument],
};

/**
 * The names a fence that does not parse declares with one of `keywords`, read
 * from its top-level text. No reading of a fragment is exact, since it is not a
 * program: this one sees through brackets, strings, comments and template
 * literals by tokenising, and so sees no name a destructuring pattern binds,
 * which are inside its brackets.
 */
function namesInText(source, keywords) {
  // Modifiers are a run, in any order and any number: `export default async
  // function Foo`, `export abstract class Bar`, `declare const baz`. Naming only
  // `export` and `declare` lost every one of those, and the lookup this replaced
  // had found them, so unifying the two turned working pages into findings. The
  // separator after the keyword takes an asterisk so `function* gen` and
  // `function *gen` are both read.
  // Anchored at a line start OR after a semicolon, because
  // `const first = 1; const second = 2;` declares both and reading only the
  // first turned a page that was correct into a finding.
  const declaration = new RegExp(
    `(?:^|;)[ \\t]*(?:(?:export|default|declare|abstract|async)[ \\t]+)*(?:${keywords})\\b[\\s*]+([A-Za-z_$][\\w$]*)`,
    "gm"
  );
  return [...topLevelOnly(source).matchAll(declaration)].map(m => m[1]);
}

/** The declaration keywords that introduce a name, and those that introduce a value. */
const NAME_KEYWORDS = "const|let|var|function|class|interface|type|enum";

const VALUE_KEYWORDS = "const|let|var|function|class";

/**
 * Which of an earlier fence's names does this one use?
 *
 * A fence that continues an example without repeating its imports is not a
 * standalone module, so compilation skipped it entirely — and
 * `api-reference/direct-api.mdx` is full of them, one calling the legacy
 * `result.docs` shape this whole check exists to catch. Compiling it alone
 * would only report the names it inherits; compiled with them, it says what it
 * does with them.
 */
/**
 * The names an earlier fence declared as VALUES, excluding what it imported.
 *
 * The distinction decides whether a fence that only calls something is
 * continuing the page or illustrating a shape. `radio({ ... })` on a field
 * catalogue mentions `option`, which an earlier fence imported, and is not a
 * program a reader pastes. `await nextly.logout()` calls a value an earlier
 * fence built, and is.
 */
export function declaredValuesIn(source, extension = "tsx") {
  const parsed = parseSample(source, extension);
  // From the parse when there is one, as `declaredNamesIn` reads it.
  const values =
    parsed === UNPARSED
      ? namesInText(source, VALUE_KEYWORDS)
      : programDeclarations(parsed.program)
          .filter(entry => entry.value)
          .flatMap(entry => entry.names);
  return [...new Set(values)];
}

/**
 * Whether every mention of `name` in this block needs a value.
 *
 * Asked of the block rather than of the diagnostic's position, because a
 * position has to survive the prelude a continuation fence is recompiled with,
 * and a mention that moved is a wrong answer given confidently. A fence that
 * uses the name in a type position anywhere keeps its finding, which is the
 * loud direction: the alternative silences a reference a reader would meet.
 */
export function usedOnlyAsValue(code, name, extension = "tsx") {
  let mentioned = false;
  let asType = false;
  walk(parseSample(code, extension).program, (node, ancestors) => {
    const isName =
      (node.type === "Identifier" || node.type === "JSXIdentifier") &&
      node.name === name;
    if (!isName) return true;
    mentioned = true;
    for (const at of [...ancestors].reverse()) {
      // `typeof X` is written in a type position and reads X out of the
      // VALUE namespace, so it is a value use however it looks. Asked before
      // the general test below, because a type query is itself a type node.
      if (at.type === "TSTypeQuery") break;
      if (isTypeNode(at)) {
        asType = true;
        break;
      }
      if (isExpressionOrStatement(at)) break;
    }
    return true;
  });
  return mentioned && !asType;
}

/**
 * Whether a node is written in a type position.
 *
 * Every TypeScript type node, and the two heritage clauses that name a type
 * where an interface extends or a class implements one. Expressions that carry
 * a type (`as`, `satisfies`, `!`) and the declarations that hold one are not
 * types themselves.
 */
function isTypeNode(node) {
  return (
    TYPE_POSITIONS.has(node.type) || /^TS\w*(?:Type|Keyword)$/.test(node.type)
  );
}

const TYPE_POSITIONS = new Set([
  "TSTypeReference",
  "TSInterfaceHeritage",
  "TSClassImplements",
]);

/** Whether a node is an expression or a statement, declarations included. */
function isExpressionOrStatement(node) {
  return /(?:Expression|Statement|Declaration|Literal)$|^JSX(?:Element|Fragment)$/.test(
    node.type
  );
}

/** Whether a block ever constructs this name. */
/**
 * The name a `new` expression needs in scope.
 *
 * `new AWS.S3Client()` needs `AWS`, not `S3Client`: the constructor is reached
 * through a namespace, and the namespace is the binding the sample forgot to
 * import. Reading only a bare identifier missed every qualified constructor.
 */
function constructorRoot(expression) {
  let at = expression;
  // Every node here is transparent to the question "what has to be in scope":
  // a property or element access reaches through its object, and parentheses,
  // `as`, `satisfies`, a non-null `!` and an angle-bracket assertion all wrap an
  // expression without changing which binding it needs.
  for (;;) {
    if (at.type === "MemberExpression") at = at.object;
    else if (TRANSPARENT.has(at.type)) at = at.expression;
    else break;
  }
  return at.type === "Identifier" ? at.name : undefined;
}

const TRANSPARENT = new Set([
  "ParenthesizedExpression",
  "TSAsExpression",
  "TSSatisfiesExpression",
  "TSNonNullExpression",
  "TSTypeAssertion",
]);

export function constructedInBlock(code, name, extension = "tsx") {
  let constructed = false;
  walk(parseSample(code, extension).program, node => {
    if (
      node.type === "NewExpression" &&
      constructorRoot(node.callee) === name
    ) {
      constructed = true;
    }
    return !constructed;
  });
  return constructed;
}
