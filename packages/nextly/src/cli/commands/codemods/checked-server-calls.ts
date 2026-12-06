/**
 * The `checked-server-calls` codemod: spells out the trust a site's own code
 * relied on when server calls were trusted by default.
 *
 * Server calls are now checked unless they ask for trust: a Direct API call
 * that passes no `overrideAccess`, and a plugin service call that passes no
 * `as`, are judged by the access rules, and as a visitor when they name
 * nobody.
 *
 * It rewrites only what it is certain of, and lists everything else. Certain
 * is read from the syntax of the call alone, never from where a value came
 * from:
 *
 * - a Direct API call made directly on the shared instance: `nextly`
 *   imported from Nextly under its own name, a getter's result
 *   (`getNextly()`, `getCachedNextly()`, `requireNextly()`, the site's
 *   `getNextlyInstance()`, each imported under its own name), or a hook's
 *   `req.nextly`; it gains `overrideAccess: true` as the first option, so an
 *   option the call already sets still wins as it did over the old default;
 * - a plugin service call made directly on `ctx.services.<service>`, where
 *   `ctx` is a parameter of a hook a `definePlugin(…)` definition holds, or a
 *   parameter typed `PluginContext`; it gains `as: "system"`;
 * - `new Nextly(…)`, with `Nextly` imported from Nextly under its own name.
 *
 * Each name in such a call must be given a value exactly once in the file,
 * and the options must be a literal whose keys are all plain names.
 *
 * Anything else that may be such a call is listed with its line, for a person
 * to look at: a second name for the instance, the context, the container or a
 * service; a name given a value more than once; a destructured service; a
 * method chosen at run time; options held in a name, spread in, or written
 * with a computed key. The codemod does not follow values from one name to
 * another to decide whether a call was trusted: that is an analysis without
 * an end, and a wrong guess there would give trust to a call that ran checked.
 *
 * Pure: text in, text out. Reading and writing files is the command's.
 *
 * @module cli/commands/codemods/checked-server-calls
 */
import type { parse } from "@babel/parser";

import {
  COLLECTION_OPTIONS_AT,
  MEDIA_OPTIONS_AT,
  MEDIA_READ_OPTIONS_AT,
  USER_OPTIONS_AT,
} from "../../../plugins/service-options-at";

/** A node of the parser's syntax tree, read field by field. */
type SyntaxNode = {
  type: string;
  start?: number | null;
  end?: number | null;
  loc?: { start: { line: number; column: number } } | null;
  [key: string]: unknown;
};

const isNode = (value: unknown): value is SyntaxNode =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as { type?: unknown }).type === "string";

/** One call the codemod rewrote, or could not. */
export interface CallSite {
  line: number;
  column: number;
  /** The call as written, up to its arguments: `nextly.find`, `ctx.services.collections.createEntry`. */
  call: string;
  /** Why it was not rewritten; set only for a call it could not rewrite. */
  reason?: string;
}

export interface CodemodResult {
  /** The rewritten text; the input unchanged where nothing was rewritten. */
  output: string;
  rewritten: CallSite[];
  unrewritable: CallSite[];
}

/**
 * The Direct API's own collection and Single methods, the ones whose access
 * the default decides. Signing in, accounts and site settings are not judged
 * by it, and are left alone.
 */
const DIRECT_METHODS: ReadonlySet<string> = new Set([
  "bulkDelete",
  "count",
  "create",
  "createFromSource",
  "delete",
  "duplicate",
  "find",
  "findByID",
  "findSingle",
  "findSingles",
  "group",
  "publish",
  "rewriteField",
  "timeseries",
  "unpublish",
  "update",
  "updateSingle",
]);

/**
 * The Direct API namespaces whose methods read the default, each taking one
 * options object. `jobs`, `notices`, `files` and `principals` are not judged
 * by it (a person's notices and a private file always name their caller),
 * `access` asks about a person it names and takes no access options, and
 * `forms` runs as a visitor whatever its options say, passing neither trust
 * nor a user on, so trust put on its calls would change nothing. Their calls
 * are left alone.
 */
export const DIRECT_NAMESPACES: ReadonlySet<string> = new Set([
  "apiKeys",
  "contentEvents",
  "email",
  "emailDeliveries",
  "emailProviders",
  "emailTemplates",
  "fieldGroups",
  "media",
  "permissions",
  "releases",
  "roles",
  "translations",
  "userFields",
  "users",
  "versions",
  "workflows",
]);

/**
 * The Direct API methods no other common object has, so a call of one made
 * anywhere but directly on the shared instance is listed: it is most likely
 * made on the Direct API.
 */
const DISTINCT_DIRECT_METHODS: ReadonlySet<string> = new Set([
  "bulkDelete",
  "createFromSource",
  "duplicate",
  "findByID",
  "findSingle",
  "findSingles",
  "rewriteField",
  "timeseries",
  "updateSingle",
]);

/** The functions that hand out the Direct API. */
const NEXTLY_GETTERS: ReadonlySet<string> = new Set([
  "getNextly",
  "getCachedNextly",
  "requireNextly",
  // What `nextly init` writes into a site's own helper.
  "getNextlyInstance",
]);

/** The helper `nextly init` writes into a site, which hands out the shared instance. */
const SITE_GETTER = "getNextlyInstance";

/**
 * Where each plugin service method takes its options, from the tables the
 * services themselves resolve options by, so the two never disagree.
 */
const SERVICE_OPTIONS_AT: Readonly<
  Record<string, Readonly<Record<string, number>>>
> = {
  collections: {
    ...COLLECTION_OPTIONS_AT,
    // The service's read on a transaction hands its arguments to
    // `listEntries` behind the transaction token, so its options sit one
    // place further out than that method's.
    listEntriesInTransaction: COLLECTION_OPTIONS_AT.listEntries + 1,
  },
  // The media reads of stored records are checked as the writes are, so a
  // plugin's read takes the same option.
  media: { ...MEDIA_OPTIONS_AT, ...MEDIA_READ_OPTIONS_AT },
  users: USER_OPTIONS_AT,
};

/** The plugin services whose calls the default decides: those above, and the history service. */
const SERVICES: ReadonlySet<string> = new Set([
  ...Object.keys(SERVICE_OPTIONS_AT),
  "versions",
]);

/** Every method of a service in {@link SERVICE_OPTIONS_AT}, whichever service. */
const SERVICE_METHODS: ReadonlySet<string> = new Set(
  Object.values(SERVICE_OPTIONS_AT).flatMap(table => Object.keys(table))
);

/**
 * The collection service's methods no other API is likely to share, by which
 * it is known when handed on without `.services` in front of it. `count`,
 * `createMany` and `updateMany` could be anything's.
 */
const COLLECTION_OWN_METHODS: ReadonlySet<string> = new Set(
  Object.keys(SERVICE_OPTIONS_AT.collections).filter(
    name => !["count", "createMany", "updateMany"].includes(name)
  )
);

/** The package the Direct API is published as. */
const NEXTLY_PACKAGE = "nextly";

/** The modules of Nextly's own package that export the instance and its getters. */
const GETTER_MODULES: ReadonlySet<string> = new Set([
  NEXTLY_PACKAGE,
  `${NEXTLY_PACKAGE}/runtime`,
]);

/** What an import from Nextly may hand out the instance by: the instance, its class, a getter, or the whole module. */
const INSTANCE_IMPORTS: ReadonlySet<string> = new Set([
  "nextly",
  "Nextly",
  "*",
  ...NEXTLY_GETTERS,
]);

/** The listing for a call that may be a Direct API call the codemod cannot be sure of. */
const DIRECT_UNSURE =
  "can't tell whether this call relied on trusted access: it is not made directly on the shared instance (`nextly`, a getter's result, or a hook's `req.nextly`). If it did, add `overrideAccess: true`";

/** The listing for a call that may be a plugin service call the codemod cannot be sure of. */
const SERVICE_UNSURE =
  "can't tell whether this call relied on trusted access: it is not made directly on `ctx.services` of a plugin hook's own parameter. If it did, add `as: \"system\"` where the plugin acts for itself";

/** The listing for a construction the codemod cannot be sure is Nextly's. */
const CONSTRUCTION_UNSURE =
  "can't tell whether this builds Nextly's own instance: `Nextly` is not imported from Nextly under its own name, or is given another value in this file. If it is, add `overrideAccess: true` where it relied on trusted access";

/** A text change: the range `[start, end)` replaced by `text`. */
interface Edit {
  start: number;
  end: number;
  text: string;
}

/** What the codemod does with one call. */
type Decision =
  | { kind: "edit"; edits: Edit[] }
  | { kind: "leave" }
  | { kind: "list"; reason: string };

/** The node an expression stands for, past wrappers that change no value. */
function unwrapped(node: unknown): unknown {
  let current = node;
  while (
    isNode(current) &&
    (current.type === "TSNonNullExpression" ||
      current.type === "TSAsExpression" ||
      current.type === "TSSatisfiesExpression" ||
      current.type === "TSTypeAssertion" ||
      current.type === "AwaitExpression" ||
      current.type === "ParenthesizedExpression")
  ) {
    current =
      current.type === "AwaitExpression"
        ? current.argument
        : current.expression;
  }
  return current;
}

/** The name of a non-computed member's property, or undefined. */
function memberName(node: unknown): string | undefined {
  if (!isNode(node)) return undefined;
  if (
    node.type !== "MemberExpression" &&
    node.type !== "OptionalMemberExpression"
  ) {
    return undefined;
  }
  if (node.computed === true) return undefined;
  const property = node.property;
  return isNode(property) && property.type === "Identifier"
    ? (property.name as string)
    : undefined;
}

/** The object a member is read off, past wrappers, or undefined for any other node. */
function memberObject(node: unknown): unknown {
  return isNode(node) &&
    (node.type === "MemberExpression" ||
      node.type === "OptionalMemberExpression")
    ? unwrapped(node.object)
    : undefined;
}

/** `node` as a call, past `await` and parentheses, or undefined. */
function callOf(node: unknown): SyntaxNode | undefined {
  const call = unwrapped(node);
  if (!isNode(call)) return undefined;
  return call.type === "CallExpression" ||
    call.type === "OptionalCallExpression"
    ? call
    : undefined;
}

/** `node`'s name where it is a plain identifier. */
function identifierName(node: unknown): string | undefined {
  return isNode(node) && node.type === "Identifier"
    ? (node.name as string)
    : undefined;
}

/** Every node under `root`, depth first. */
function walk(root: SyntaxNode, visit: (node: SyntaxNode) => void): void {
  visit(root);
  for (const [key, value] of Object.entries(root)) {
    if (key === "loc" || key === "extra") continue;
    if (Array.isArray(value)) {
      for (const item of value) if (isNode(item)) walk(item, visit);
    } else if (isNode(value)) {
      walk(value, visit);
    }
  }
}

/** The identifiers a binding pattern gives a value: `a`, `a = b`, `...a`, `[a]`, `{ a: { b } }`. */
function bindingIdentifiers(pattern: unknown): SyntaxNode[] {
  if (!isNode(pattern)) return [];
  switch (pattern.type) {
    case "Identifier":
      return [pattern];
    case "AssignmentPattern":
      return bindingIdentifiers(pattern.left);
    case "RestElement":
      return bindingIdentifiers(pattern.argument);
    case "TSParameterProperty":
      return bindingIdentifiers(pattern.parameter);
    case "ArrayPattern":
      return ((pattern.elements as unknown[]) ?? []).flatMap(
        bindingIdentifiers
      );
    case "ObjectPattern":
      return ((pattern.properties as unknown[]) ?? []).flatMap(property =>
        isNode(property)
          ? bindingIdentifiers(
              property.type === "RestElement"
                ? property.argument
                : property.value
            )
          : []
      );
    default:
      return [];
  }
}

/** The nodes that take parameters: a function, an arrow, or a method. */
const FUNCTION_TYPES: ReadonlySet<string> = new Set([
  "FunctionDeclaration",
  "FunctionExpression",
  "ArrowFunctionExpression",
  "ObjectMethod",
  "ClassMethod",
]);

/**
 * The identifiers `node` gives a value: its parameters, a function's or a
 * class's name, a caught error, a variable given a value where it is declared,
 * an assignment's target, and an import's local names. A `let` with no value
 * gives none, so `let saved; saved = ctx` gives `saved` one value, not two.
 */
function givenIdentifiers(node: SyntaxNode): SyntaxNode[] {
  if (FUNCTION_TYPES.has(node.type)) {
    const own =
      node.type === "FunctionDeclaration" ? bindingIdentifiers(node.id) : [];
    const params = ((node.params as unknown[]) ?? []).flatMap(
      bindingIdentifiers
    );
    return [...own, ...params];
  }
  switch (node.type) {
    case "ClassDeclaration":
      return bindingIdentifiers(node.id);
    case "CatchClause":
      return bindingIdentifiers(node.param);
    case "VariableDeclarator":
      return node.init == null ? [] : bindingIdentifiers(node.id);
    case "AssignmentExpression":
      return bindingIdentifiers(node.left);
    // `for (const x of xs)` and `for (x in xs)` give `x` a value each turn,
    // though the declaration has no initializer and the loop no assignment.
    case "ForOfStatement":
    case "ForInStatement":
      return loopTargets(node.left);
    case "ImportSpecifier":
    case "ImportDefaultSpecifier":
    case "ImportNamespaceSpecifier":
      return isNode(node.local) ? [node.local] : [];
    default:
      return [];
  }
}

/** What a loop's head gives values to: its declaration's names, or the target it assigns. */
function loopTargets(left: unknown): SyntaxNode[] {
  if (isNode(left) && left.type === "VariableDeclaration") {
    return ((left.declarations as unknown[]) ?? []).flatMap(declarator =>
      isNode(declarator) ? bindingIdentifiers(declarator.id) : []
    );
  }
  return bindingIdentifiers(left);
}

/** The plain type name `id` is declared with: `PluginContext` of `(ctx: PluginContext) => …`. */
function typeNameOf(id: SyntaxNode): string | undefined {
  const annotation = id.typeAnnotation;
  const type = isNode(annotation) ? annotation.typeAnnotation : undefined;
  if (!isNode(type) || type.type !== "TSTypeReference") return undefined;
  return identifierName(type.typeName);
}

/**
 * The functions a plugin's definition holds, in its objects and lists: the
 * hooks Nextly calls with the context. A function inside one of them is not
 * one, since what its own caller hands it may be anything.
 */
function definitionHooks(node: unknown): SyntaxNode[] {
  if (!isNode(node)) return [];
  if (FUNCTION_TYPES.has(node.type)) return [node];
  if (node.type === "ArrayExpression") {
    return ((node.elements as unknown[]) ?? []).flatMap(definitionHooks);
  }
  if (node.type !== "ObjectExpression") return [];
  return ((node.properties as unknown[]) ?? []).flatMap(property => {
    if (!isNode(property)) return [];
    if (property.type === "ObjectMethod") return [property];
    return property.type === "ObjectProperty"
      ? definitionHooks(property.value)
      : [];
  });
}

/**
 * Whether `module` is one of the site's own, not a package: a relative or
 * absolute path, or a path alias (`@/lib/nextly`, `~/lib`, `#lib`).
 */
function siteModule(module: string): boolean {
  return /^(\.|\/|@\/|~\/|#)/.test(module);
}

/** Whether `module` is one of Nextly's: `nextly`, a subpath of it, or an `@nextlyhq` package. */
function isNextlyModule(module: string): boolean {
  return (
    module === NEXTLY_PACKAGE ||
    module.startsWith(`${NEXTLY_PACKAGE}/`) ||
    module.startsWith("@nextlyhq/")
  );
}

/** The name an import specifier brings in: `requireNextly` of `requireNextly as getCms`. */
function importedName(specifier: SyntaxNode): string | undefined {
  const imported = specifier.imported;
  if (!isNode(imported)) return undefined;
  return identifierName(imported) ?? (imported.value as string | undefined);
}

/** What one file says of itself, read once from its syntax. */
interface FileFacts {
  /** Whether it imports from one of Nextly's packages, a type import included. */
  importsFromNextly: boolean;
  /** How many values each name is given in the file, by any declaration or assignment. */
  given: ReadonlyMap<string, number>;
  /**
   * The names it imports a Nextly value under, from `nextly` or
   * `nextly/runtime` (and the site's `getNextlyInstance` from a module of its
   * own), each with the name it is imported as; a whole-module import is
   * `*`. Type imports bring in no value and are not among them.
   */
  nextlyImports: ReadonlyMap<string, string>;
  /** The values it imports from a module of the site's own: `cms` of `import { cms } from "@/lib/cms"`. */
  siteImports: ReadonlySet<string>;
  /**
   * Every name it imports from one of Nextly's packages, a type included,
   * with the name it is imported as: `definePlugin`, `PluginContext`.
   */
  fromNextlyPackages: ReadonlyMap<string, string>;
  /** The names a function's parameter gives a value: `req` of `({ req, doc }) => …`. */
  parameters: ReadonlySet<string>;
  /** The names of the parameters a plugin hook is handed its context by. */
  contexts: ReadonlySet<string>;
  /** Names that may hold the Direct API, read loosely, to list calls on them (never to rewrite). */
  mayHoldNextly: ReadonlySet<string>;
  /** Names that may hold a plugin's services or one of them, read loosely, to list calls on them. */
  mayHoldServices: ReadonlySet<string>;
  /** The file that configures the shared instance, whose default its calls follow. */
  sharedConfiguredIn?: string;
}

/** The {@link FileFacts} of the file `root`. */
function factsOf(root: SyntaxNode): FileFacts {
  const given = new Map<string, number>();
  const nextlyImports = new Map<string, string>();
  const siteImports = new Set<string>();
  const fromNextlyPackages = new Map<string, string>();
  const parameters = new Set<string>();
  walk(root, node => {
    for (const id of givenIdentifiers(node)) {
      const name = id.name as string;
      given.set(name, (given.get(name) ?? 0) + 1);
    }
    for (const id of parameterIdentifiers(node))
      parameters.add(id.name as string);
    if (node.type === "ImportDeclaration") {
      const module = isNode(node.source) ? String(node.source.value) : "";
      readImport(node, module, nextlyImports, siteImports);
      if (isNextlyModule(module)) readPackageImport(node, fromNextlyPackages);
    }
  });
  const known = {
    importsFromNextly: fromNextlyPackages.size > 0 || importsAnyNextly(root),
    given,
    nextlyImports,
    siteImports,
    fromNextlyPackages,
    parameters,
  };
  const contexts = new Set<string>();
  walk(root, node => {
    for (const name of contextNames(node, known)) contexts.add(name);
  });
  const facts = { ...known, contexts };
  return { ...facts, ...mayHold(root, facts) };
}

/** Whether `root` imports anything from one of Nextly's packages, a bare `import "nextly/…"` included. */
function importsAnyNextly(root: SyntaxNode): boolean {
  let found = false;
  walk(root, node => {
    if (node.type !== "ImportDeclaration") return;
    const module = isNode(node.source) ? String(node.source.value) : "";
    if (isNextlyModule(module)) found = true;
  });
  return found;
}

/** Records the names an import from one of Nextly's packages brings in, types included. */
function readPackageImport(node: SyntaxNode, into: Map<string, string>): void {
  for (const specifier of (node.specifiers as unknown[]) ?? []) {
    if (!isNode(specifier) || specifier.type !== "ImportSpecifier") continue;
    const local = identifierName(specifier.local);
    const imported = importedName(specifier);
    if (local !== undefined && imported !== undefined)
      into.set(local, imported);
  }
}

/** The identifiers a function's parameters give values, through any pattern. */
function parameterIdentifiers(node: SyntaxNode): SyntaxNode[] {
  return FUNCTION_TYPES.has(node.type)
    ? ((node.params as unknown[]) ?? []).flatMap(bindingIdentifiers)
    : [];
}

/** Whether `local` is Nextly's own `name`, imported from one of its packages under its own name and given no other value. */
function nextlysOwn(local: string, name: string, facts: ContextFacts): boolean {
  return (
    local === name &&
    facts.fromNextlyPackages.get(local) === name &&
    givenOnce(local, facts)
  );
}

/** Records an import declaration's names: Nextly's own values, and the site's. */
function readImport(
  node: SyntaxNode,
  module: string,
  nextlyImports: Map<string, string>,
  siteImports: Set<string>
): void {
  if (node.importKind === "type") return;
  const fromNextly = GETTER_MODULES.has(module);
  if (!fromNextly && !siteModule(module)) return;
  for (const specifier of (node.specifiers as unknown[]) ?? []) {
    const named = specifierNames(specifier);
    if (named === undefined) continue;
    // The helper `nextly init` writes lives in the site's own code.
    if (fromNextly || named.imported === SITE_GETTER) {
      nextlyImports.set(named.local, named.imported);
    } else {
      siteImports.add(named.local);
    }
  }
}

/**
 * A value import specifier's local name and the name it imports, `*` for a
 * whole module and `default` for a default; undefined for a type import.
 */
function specifierNames(
  specifier: unknown
): { local: string; imported: string } | undefined {
  if (!isNode(specifier) || specifier.importKind === "type") return undefined;
  const local = identifierName(specifier.local);
  const imported =
    specifier.type === "ImportNamespaceSpecifier"
      ? "*"
      : specifier.type === "ImportDefaultSpecifier"
        ? "default"
        : importedName(specifier);
  return local === undefined || imported === undefined
    ? undefined
    : { local, imported };
}

/** What reading a plugin's context needs of the file. */
type ContextFacts = Pick<
  FileFacts,
  "importsFromNextly" | "given" | "fromNextlyPackages"
>;

/**
 * The names `node` gives a plugin's context: a parameter typed
 * `PluginContext`, or a parameter of a hook a `definePlugin(…)` call holds,
 * each of them imported from one of Nextly's packages under its own name and
 * given no other value in the file. Destructured parameters give none: a
 * service taken out of the context is not the context.
 */
function contextNames(node: SyntaxNode, facts: ContextFacts): string[] {
  if (FUNCTION_TYPES.has(node.type)) {
    return ((node.params as unknown[]) ?? []).flatMap(param =>
      isNode(param) &&
      param.type === "Identifier" &&
      typeNameOf(param) === "PluginContext" &&
      nextlysOwn("PluginContext", "PluginContext", facts)
        ? [param.name as string]
        : []
    );
  }
  if (node.type !== "CallExpression") return [];
  const callee = identifierName(unwrapped(node.callee));
  if (callee === undefined || !nextlysOwn(callee, "definePlugin", facts)) {
    return [];
  }
  return ((node.arguments as unknown[]) ?? [])
    .flatMap(definitionHooks)
    .flatMap(hook =>
      ((hook.params as unknown[]) ?? []).flatMap(param => {
        const name = identifierName(param);
        return name === undefined ? [] : [name];
      })
    );
}

/** Whether `name` is given exactly one value in the file, so every use of it reaches that one. */
function givenOnce(name: string, facts: Pick<FileFacts, "given">): boolean {
  return facts.given.get(name) === 1;
}

/**
 * The names that may hold the Direct API or a plugin's services, read
 * loosely across the file: a name given a value that mentions either, by a
 * declaration, an assignment or a destructuring, and so on through names given
 * such a name, until nothing new is found. Used only to LIST calls on them:
 * the codemod never gives trust to a call through a name it reads this way.
 */
function mayHold(
  root: SyntaxNode,
  facts: Pick<FileFacts, "nextlyImports" | "contexts">
): Pick<FileFacts, "mayHoldNextly" | "mayHoldServices"> {
  const held = {
    mayHoldNextly: new Set<string>(),
    mayHoldServices: new Set<string>(facts.contexts),
  };
  const flows: Flow[] = [];
  walk(root, node => readFlow(node, held, flows));
  while (spread(flows, held, facts.nextlyImports)) {
    // Each pass adds the names given a name the last pass added.
  }
  return held;
}

/** A value given to names: `const { a, b } = from`, `a = from`. */
interface Flow {
  names: string[];
  from: unknown;
}

/** The names that may hold the instance or the services, as {@link mayHold} grows them. */
interface Held {
  mayHoldNextly: Set<string>;
  mayHoldServices: Set<string>;
}

/**
 * Reads what `node` says of the names it gives values: a flow from a value
 * into names, or names that hold the instance or the services by how they
 * are written.
 */
function readFlow(node: SyntaxNode, held: Held, flows: Flow[]): void {
  holdByKey(node, held);
  holdByParam(node, held);
  const flow = flowOf(node);
  if (flow !== undefined) flows.push(flow);
}

/** `{ nextly: api }` and `{ services: s }` taken out of anything hold what their key says. */
function holdByKey(node: SyntaxNode, held: Held): void {
  if (node.type !== "ObjectProperty" || node.computed === true) return;
  const key = identifierName(node.key);
  const into =
    key === "nextly"
      ? held.mayHoldNextly
      : key === "services"
        ? held.mayHoldServices
        : undefined;
  if (into !== undefined) addAll(into, namesOf(node.value));
}

/** A parameter named `nextly`, or typed `Nextly`, is handed an instance. */
function holdByParam(node: SyntaxNode, held: Held): void {
  if (!FUNCTION_TYPES.has(node.type)) return;
  const ids = ((node.params as unknown[]) ?? []).flatMap(bindingIdentifiers);
  const named = ids.filter(
    id => id.name === "nextly" || typeNameOf(id) === "Nextly"
  );
  addAll(
    held.mayHoldNextly,
    named.map(id => id.name as string)
  );
}

/** The value `node` gives names: a declaration's, or an assignment's. */
function flowOf(node: SyntaxNode): Flow | undefined {
  if (node.type === "VariableDeclarator" && node.init != null) {
    return { names: namesOf(node.id), from: node.init };
  }
  if (node.type === "AssignmentExpression") {
    return { names: namesOf(node.left), from: node.right };
  }
  return undefined;
}

/** Adds `names` to `set`; whether any was new. */
function addAll(set: Set<string>, names: readonly string[]): boolean {
  const before = set.size;
  for (const name of names) set.add(name);
  return set.size > before;
}

/** One pass of {@link mayHold}: whether any flow gave a name something it may hold. */
function spread(
  flows: readonly Flow[],
  held: Held,
  nextlyImports: ReadonlyMap<string, string>
): boolean {
  let grew = false;
  for (const { names, from } of flows) {
    const nextly = mentionsNextly(from, nextlyImports, held.mayHoldNextly);
    const services = mentionsServices(from, held.mayHoldServices);
    if (nextly && addAll(held.mayHoldNextly, names)) grew = true;
    if (services && addAll(held.mayHoldServices, names)) grew = true;
  }
  return grew;
}

/** The names a binding target gives a value. */
function namesOf(pattern: unknown): string[] {
  return bindingIdentifiers(pattern).map(id => id.name as string);
}

/**
 * Whether `value` mentions the Direct API anywhere in it: the name `nextly`,
 * a `.nextly` member, a getter's call, `new Nextly`, or a name that may hold
 * the instance.
 */
function mentionsNextly(
  value: unknown,
  nextlyImports: ReadonlyMap<string, string>,
  mayHoldNextly: ReadonlySet<string>
): boolean {
  if (!isNode(value)) return false;
  let found = false;
  walk(value, node => {
    const name = identifierName(node);
    if (name !== undefined) {
      const imported = nextlyImports.get(name);
      if (
        name === "nextly" ||
        name === "Nextly" ||
        NEXTLY_GETTERS.has(name) ||
        mayHoldNextly.has(name) ||
        (imported !== undefined && INSTANCE_IMPORTS.has(imported))
      ) {
        found = true;
      }
    }
  });
  return found;
}

/** Whether `value` mentions a plugin's services anywhere in it: `.services`, or a name that may hold them. */
function mentionsServices(
  value: unknown,
  mayHoldServices: ReadonlySet<string>
): boolean {
  if (!isNode(value)) return false;
  let found = false;
  walk(value, node => {
    const name = identifierName(node);
    if (name === "services" || (name && mayHoldServices.has(name))) {
      found = true;
    }
  });
  return found;
}

/**
 * Whether `node` is the shared instance, written so there is no doubt: the
 * name `nextly` imported from Nextly under its own name, a getter's call with
 * no arguments, imported under its own name, or a request's `nextly`
 * (`req.nextly`, `request.nextly`, `args.req.nextly`).
 */
function sharedInstance(node: unknown, facts: FileFacts): boolean {
  const value = unwrapped(node);
  const name = identifierName(value);
  if (name !== undefined) {
    return (
      name === "nextly" &&
      facts.nextlyImports.get(name) === "nextly" &&
      givenOnce(name, facts)
    );
  }
  if (memberName(value) === "nextly") {
    return hookRequest(memberObject(value), facts);
  }
  const call = callOf(value);
  if (!call || ((call.arguments as unknown[]) ?? []).length > 0) return false;
  const getter = identifierName(unwrapped(call.callee));
  return (
    getter !== undefined &&
    NEXTLY_GETTERS.has(getter) &&
    facts.nextlyImports.get(getter) === getter &&
    givenOnce(getter, facts)
  );
}

/**
 * Whether `node` is the request a hook is handed: `req` or `request`, given
 * its one value in the file by a function's parameter (`({ req, doc }) => …`).
 * An object of that name the file builds, or one reached as a member
 * (`args.req`), may hold any instance.
 */
function hookRequest(node: unknown, facts: FileFacts): boolean {
  const name = identifierName(unwrapped(node));
  return (
    (name === "req" || name === "request") &&
    facts.parameters.has(name) &&
    givenOnce(name, facts)
  );
}

/** Whether `node` is `requireNextly(config)`, by any name it is imported under: an instance whose default is set where it was first built. */
function configuredInstance(node: unknown, facts: FileFacts): boolean {
  const call = callOf(node);
  if (!call || ((call.arguments as unknown[]) ?? []).length === 0) return false;
  const getter = identifierName(unwrapped(call.callee));
  return (
    getter !== undefined && facts.nextlyImports.get(getter) === "requireNextly"
  );
}

/**
 * The instance a Direct API call `owner.method(…)` is made on, and whether it
 * is reached through a namespace: `nextly` of `nextly.find`, of
 * `nextly.users.find` and of `nextly.media.folders.list`. Undefined where the
 * call is no Direct API method.
 */
function directInstance(
  owner: unknown,
  method: string
): { instance: unknown; ofNamespace: boolean } | undefined {
  const namespace = memberName(owner);
  const parent = memberObject(owner);
  // `nextly.media.folders.list(...)`: a namespace inside `media`.
  if (
    (namespace === "folders" && memberName(parent) === "media") ||
    (namespace === "settings" && memberName(parent) === "workflows")
  ) {
    return { instance: memberObject(parent), ofNamespace: true };
  }
  if (namespace !== undefined && DIRECT_NAMESPACES.has(namespace)) {
    return { instance: parent, ofNamespace: true };
  }
  return DIRECT_METHODS.has(method)
    ? { instance: owner, ofNamespace: false }
    : undefined;
}

/**
 * The service a call `owner.method(…)` is made on, where `owner` is
 * `ctx.services.<service>` and `ctx` is a plugin hook's own context
 * parameter, given no other value in the file. Undefined for any other owner.
 */
function certainService(owner: unknown, facts: FileFacts): string | undefined {
  const service = memberName(owner);
  if (service === undefined || !SERVICES.has(service)) return undefined;
  const container = memberObject(owner);
  if (memberName(container) !== "services") return undefined;
  const context = identifierName(memberObject(container));
  return context !== undefined &&
    facts.importsFromNextly &&
    facts.contexts.has(context) &&
    givenOnce(context, facts)
    ? service
    : undefined;
}

/**
 * Whether an options object is a literal whose keys are all plain names,
 * so what each option says is read as written: no spread, no computed key,
 * no quoted key, no method.
 */
function plainOptions(object: SyntaxNode): boolean {
  return ((object.properties as unknown[]) ?? []).every(
    property =>
      isNode(property) &&
      property.type === "ObjectProperty" &&
      property.computed !== true &&
      isNode(property.key) &&
      property.key.type === "Identifier"
  );
}

/** The keys an options literal writes, each with its value; read only where {@link plainOptions} holds. */
function optionValues(object: SyntaxNode): Map<string, unknown> {
  const values = new Map<string, unknown>();
  for (const property of (object.properties as unknown[]) ?? []) {
    if (!isNode(property) || property.type !== "ObjectProperty") continue;
    const name = identifierName(property.key);
    if (name !== undefined && property.computed !== true) {
      values.set(name, property.value);
    }
  }
  return values;
}

/**
 * Whether a value may be undefined when the call runs: a name, a member read,
 * or a choice between values. Such a value followed the old trusted default
 * when it was undefined, and is checked now, so it does not say who the call
 * is made as.
 */
function mayBeUndefined(value: unknown): boolean {
  const plain = unwrapped(value);
  if (!isNode(plain)) return true;
  return [
    "Identifier",
    "MemberExpression",
    "OptionalMemberExpression",
    "OptionalCallExpression",
    "ConditionalExpression",
    "LogicalExpression",
  ].includes(plain.type);
}

/** Whether a value is the literal `kind` (`BooleanLiteral`, `StringLiteral`). */
const literal =
  (kind: string) =>
  (value: unknown): boolean => {
    const plain = unwrapped(value);
    return isNode(plain) && plain.type === kind;
  };

/** The keys that say who a call is made as, each with what a sure value is. */
type AccessKeys = Readonly<Record<string, (value: unknown) => boolean>>;

/** A Direct API call's: `overrideAccess` as a literal, or a person it names. */
const DIRECT_ACCESS: AccessKeys = {
  overrideAccess: literal("BooleanLiteral"),
  principal: value => !mayBeUndefined(value),
};
/** A plugin service call's: `as` as a literal, or a person it names. */
const SERVICE_ACCESS: AccessKeys = {
  as: literal("StringLiteral"),
  principal: value => !mayBeUndefined(value),
};
/** An instance of one's own: its default, as a literal. */
const CONSTRUCTION_ACCESS: AccessKeys = {
  overrideAccess: literal("BooleanLiteral"),
};

/**
 * What a plain options literal says about who the call is made as: `stated`
 * by a key whose value cannot be undefined, `unsure` where such a key's value
 * may be, or `absent`.
 */
function accessSaid(
  object: SyntaxNode,
  rules: AccessKeys
): { said: "stated" } | { said: "unsure"; key: string } | { said: "absent" } {
  const values = optionValues(object);
  let unsure: string | undefined;
  for (const [key, sure] of Object.entries(rules)) {
    if (!values.has(key)) continue;
    if (sure(values.get(key))) return { said: "stated" };
    unsure ??= key;
  }
  return unsure === undefined
    ? { said: "absent" }
    : { said: "unsure", key: unsure };
}

/** The listing for an access option whose value may be undefined. */
function unsureListing(key: string): Decision {
  return {
    kind: "list",
    reason: `its \`${key}\` is a value that may be undefined: an undefined one was trusted before and is checked now, so give it one that cannot be`,
  };
}

/** The listing for options the codemod cannot read as written. */
const OPTIONS_UNREAD: Decision = {
  kind: "list",
  reason:
    'its options are held in a name, spread in, or written with keys that are not plain names, so what they say cannot be read here: where it must skip the rules, give it `overrideAccess: true` (`as: "system"` on a plugin service)',
};

/** The object literal an argument is, past `as` and `satisfies`, or undefined. */
function objectLiteral(node: unknown): SyntaxNode | undefined {
  let current = node;
  while (
    isNode(current) &&
    (current.type === "TSAsExpression" ||
      current.type === "TSSatisfiesExpression" ||
      current.type === "ParenthesizedExpression")
  ) {
    current = current.expression;
  }
  return isNode(current) && current.type === "ObjectExpression"
    ? current
    : undefined;
}

/**
 * The edit that puts `entry` first in `object`, laid out as the object's own
 * first entry is: on its own line where that one is, on the same line where
 * it is not.
 */
function firstEntry(source: string, object: SyntaxNode, entry: string): Edit {
  const open = object.start as number;
  const properties = (object.properties as SyntaxNode[]) ?? [];
  if (properties.length === 0) {
    return { start: open, end: object.end as number, text: `{ ${entry} }` };
  }
  const first = properties[0].start as number;
  const between = source.slice(open + 1, first);
  const newline = between.lastIndexOf("\n");
  // On a line of its own: the same line break, a Windows one included, and
  // indentation as the first entry.
  if (newline !== -1) {
    const lineBreak = between[newline - 1] === "\r" ? newline - 1 : newline;
    return {
      start: first,
      end: first,
      text: `${entry},${between.slice(lineBreak)}`,
    };
  }
  return { start: first, end: first, text: `${entry}, ` };
}

/** The call's callee as written, for the report. */
function calleeText(source: string, call: SyntaxNode): string {
  const callee = call.callee as SyntaxNode;
  return source
    .slice(callee.start as number, callee.end as number)
    .replace(/\s+/g, " ");
}

/** A Direct API call on the shared instance: trust put first, so whatever the call says still wins. */
function directDecision(source: string, call: SyntaxNode): Decision {
  const args = (call.arguments as SyntaxNode[]) ?? [];
  if (args.length === 0) {
    // `nextly.users.find()`: the options it never passed.
    const end = (call.end as number) - 1;
    return {
      kind: "edit",
      edits: [{ start: end, end, text: "{ overrideAccess: true }" }],
    };
  }
  if (args.some(arg => arg.type === "SpreadElement")) {
    return { kind: "list", reason: "its arguments are spread in" };
  }
  const object = objectLiteral(args[0]);
  if (!object || !plainOptions(object)) return OPTIONS_UNREAD;
  const access = accessSaid(object, DIRECT_ACCESS);
  if (access.said === "stated") return { kind: "leave" };
  if (access.said === "unsure") return unsureListing(access.key);
  return {
    kind: "edit",
    edits: [firstEntry(source, object, "overrideAccess: true")],
  };
}

/**
 * A plugin service call on a hook's own context: `as: "system"` where it named
 * no caller and no `as`. `ignoredItsCaller` marks the services that ran as the
 * system whoever their options named (`users` and the media reads).
 */
function serviceDecision(
  source: string,
  call: SyntaxNode,
  at: number,
  ignoredItsCaller: boolean
): Decision {
  const args = (call.arguments as SyntaxNode[]) ?? [];
  if (args.some(arg => arg.type === "SpreadElement")) {
    return { kind: "list", reason: "its arguments are spread in" };
  }
  if (args.length <= at) {
    // The options are left off: added in their place, with `undefined` for
    // any argument between that was left off too.
    const last = args[args.length - 1];
    if (!last)
      return { kind: "list", reason: "it passes none of its arguments" };
    const fill = Array.from({ length: at - args.length }, () => "undefined");
    const text = [...fill, '{ as: "system" }']
      .map(part => `, ${part}`)
      .join("");
    const end = last.end as number;
    return { kind: "edit", edits: [{ start: end, end, text }] };
  }
  const options = args[at];
  if (identifierName(options) === "undefined") {
    return {
      kind: "edit",
      edits: [
        {
          start: options.start as number,
          end: options.end as number,
          text: '{ as: "system" }',
        },
      ],
    };
  }
  const object = objectLiteral(options);
  if (!object || !plainOptions(object)) return OPTIONS_UNREAD;
  const access = accessSaid(object, SERVICE_ACCESS);
  if (access.said === "stated") return { kind: "leave" };
  if (access.said === "unsure") return unsureListing(access.key);
  if (optionValues(object).has("user")) {
    return {
      kind: "list",
      reason: ignoredItsCaller
        ? 'it names a `user` and no `as`: it ran as the system whoever it named, and is now checked as that user; where the plugin acts for itself, add `as: "system"`'
        : 'it names a `user` and no `as`: if the user can be absent, add `as: "user"` or `as: "system"`',
    };
  }
  return { kind: "edit", edits: [firstEntry(source, object, 'as: "system"')] };
}

/** What the codemod does with a service call on a hook's own context. */
function certainServiceDecision(
  source: string,
  call: SyntaxNode,
  service: string,
  method: string
): Decision | undefined {
  if (service === "versions") {
    return {
      kind: "list",
      reason:
        'a versions call with no `as` is checked now; where the plugin acts for itself, add `as: "system"` to its options',
    };
  }
  const positions = SERVICE_OPTIONS_AT[service];
  if (!Object.hasOwn(positions, method)) return undefined;
  const ignoredItsCaller =
    service === "users" ||
    (service === "media" && Object.hasOwn(MEDIA_READ_OPTIONS_AT, method));
  return serviceDecision(source, call, positions[method], ignoredItsCaller);
}

/**
 * A rewrite of a call on the shared instance, kept unless another file
 * configures that instance with `requireNextly(config)`, whose default its
 * calls follow, which this file cannot see: then it is listed.
 */
function sharedEdit(decision: Decision, facts: FileFacts): Decision {
  if (decision.kind !== "edit" || facts.sharedConfiguredIn === undefined) {
    return decision;
  }
  return {
    kind: "list",
    reason: `the shared instance is configured with \`requireNextly(config)\` in ${facts.sharedConfiguredIn}, whose default its calls follow: where one must skip the rules, add \`overrideAccess: true\``,
  };
}

/**
 * `requireNextly(defaults)` that now throws `INVALID_INPUT` before any call
 * runs: the shared instance refuses trust, a `user` and an `actor` as its
 * default. Listed where the defaults ask for any of them, or may.
 */
function refusedDefaultListing(
  call: SyntaxNode,
  facts: FileFacts
): Decision | undefined {
  const getter = identifierName(unwrapped(call.callee));
  if (
    getter === undefined ||
    facts.nextlyImports.get(getter) !== "requireNextly"
  )
    return undefined;
  const options = ((call.arguments as SyntaxNode[]) ?? [])[0];
  if (options === undefined) return undefined;
  const object = objectLiteral(options);
  const refused =
    object && plainOptions(object) ? refusedDefault(object) : "unread";
  return refused === undefined
    ? undefined
    : { kind: "list", reason: SHARED_DEFAULT_REASONS[refused] };
}

/** Which default the shared instance refuses that a plain options literal asks for. */
function refusedDefault(
  object: SyntaxNode
): keyof typeof SHARED_DEFAULT_REASONS | undefined {
  const values = optionValues(object);
  if (values.has("user") || values.has("actor")) return "person";
  if (!values.has("overrideAccess")) return undefined;
  const value = unwrapped(values.get("overrideAccess"));
  const checked =
    isNode(value) && value.type === "BooleanLiteral" && value.value === false;
  return checked ? undefined : "trust";
}

/** Why each `requireNextly` default the shared instance refuses is listed. */
const SHARED_DEFAULT_REASONS = {
  trust:
    "`requireNextly({ overrideAccess: true })` now throws `INVALID_INPUT`: the shared instance cannot be trusted as a whole. Take the trust off here, and pass `overrideAccess: true` on each call that must skip the rules, or make an instance of your own with `new Nextly({ overrideAccess: true })`",
  person:
    "`requireNextly({ user })` and `requireNextly({ actor })` now throw `INVALID_INPUT`: the shared instance cannot act as one person for every caller. Pass `user` on each call made as the person, or make an instance of your own with `new Nextly({ user })`",
  unread:
    "`requireNextly(defaults)` now throws `INVALID_INPUT` where the defaults set `overrideAccess: true`, a `user` or an `actor`, and these could not be read here: check them, and pass trust or the person on each call, or make an instance of your own with `new Nextly(defaults)`",
} as const;

/** Whether a Direct API call's first options already state who it is made as, so nothing is owed. */
function statesAccess(
  call: SyntaxNode,
  at: number,
  rules: AccessKeys
): boolean {
  const object = objectLiteral(((call.arguments as SyntaxNode[]) ?? [])[at]);
  return (
    object !== undefined &&
    plainOptions(object) &&
    accessSaid(object, rules).said === "stated"
  );
}

/** Whether a call's options name a collection or a Single: `{ collection }`, `{ slug }`. */
function namesTarget(call: SyntaxNode): boolean {
  const object = objectLiteral(((call.arguments as SyntaxNode[]) ?? [])[0]);
  if (!object) return false;
  return ((object.properties as unknown[]) ?? []).some(property => {
    if (!isNode(property) || property.type !== "ObjectProperty") return false;
    const key = property.key;
    const name = identifierName(key) ?? (isNode(key) ? key.value : undefined);
    return name === "collection" || name === "slug";
  });
}

/** Whether `node` may be the Direct API, read loosely: it mentions it, or is a value of the site's own module. */
function mayBeNextly(node: unknown, facts: FileFacts): boolean {
  if (mentionsNextly(node, facts.nextlyImports, facts.mayHoldNextly)) {
    return true;
  }
  const name = identifierName(unwrapped(node));
  return name !== undefined && facts.siteImports.has(name);
}

/**
 * A call that may be a Direct API call but is not made directly on the shared
 * instance: listed, never rewritten. Which calls: a method only the Direct API
 * has, any of its methods on a value that mentions it (a second name for it, a
 * `nextly` passed in, `deps.nextly`, a value of the site's own module) or whose
 * options name a collection or a Single, and a namespace's method on such a
 * value. `items.find(fn)` is left alone.
 */
function directListing(
  call: SyntaxNode,
  method: string,
  route: { instance: unknown; ofNamespace: boolean },
  facts: FileFacts
): Decision | undefined {
  if (statesAccess(call, 0, DIRECT_ACCESS)) return undefined;
  // A namespace's method is listed on what any function returns too:
  // `site().users.find(…)` may be made on the instance a site's helper hands.
  const maybe = route.ofNamespace
    ? mayBeNextly(route.instance, facts) || callOf(route.instance) !== undefined
    : DISTINCT_DIRECT_METHODS.has(method) ||
      namesTarget(call) ||
      // A shared name (`find`) on a value of the site's own module may be any
      // object's: only one that mentions the instance is listed.
      mentionsNextly(route.instance, facts.nextlyImports, facts.mayHoldNextly);
  if (!maybe) return undefined;
  if (configuredInstance(route.instance, facts)) {
    return {
      kind: "list",
      reason:
        "it is made on `requireNextly(config)`'s instance, whose default is set where it was first built: if it must skip the rules, add `overrideAccess: true`",
    };
  }
  return { kind: "list", reason: DIRECT_UNSURE };
}

/**
 * A call that may be a plugin service call but is not made directly on a
 * hook's own `ctx.services`: listed, never rewritten. Which calls: a service
 * method on `.services.<service>` of anything else, on a name that may hold
 * the services or one of them, and the collection service's own methods on a
 * value named `collections`.
 */
function serviceListing(
  call: SyntaxNode,
  owner: unknown,
  method: string,
  facts: FileFacts
): Decision | undefined {
  const service = memberName(owner);
  const ownerName = identifierName(owner);
  // `<anything>.services.<service>.method(…)`, or off a name that may hold
  // the services (`s.users.findById` where `s = ctx.services`).
  const offServices =
    service !== undefined &&
    SERVICES.has(service) &&
    mentionsServices(memberObject(owner), facts.mayHoldServices) &&
    (service === "versions" ||
      Object.hasOwn(SERVICE_OPTIONS_AT[service] ?? {}, method));
  // `files.findById(…)` where `files` may hold a service.
  const held =
    ownerName !== undefined &&
    facts.mayHoldServices.has(ownerName) &&
    SERVICE_METHODS.has(method);
  // `deps.collections.updateEntry(…)`: likely the collection service handed on.
  const handedOn =
    (service ?? ownerName) === "collections" &&
    COLLECTION_OWN_METHODS.has(method);
  if (!offServices && !held && !handedOn) return undefined;
  const at =
    service !== undefined && Object.hasOwn(SERVICE_OPTIONS_AT, service)
      ? SERVICE_OPTIONS_AT[service][method]
      : undefined;
  if (at !== undefined && statesAccess(call, at, SERVICE_ACCESS)) {
    return undefined;
  }
  return { kind: "list", reason: SERVICE_UNSURE };
}

/** The member `call` calls, `owner.method(...)`, or undefined for any other call. */
function calledMember(
  call: SyntaxNode
):
  | { owner: unknown; method: string | undefined; computed: boolean }
  | undefined {
  const callee = unwrapped(call.callee);
  if (
    !isNode(callee) ||
    (callee.type !== "MemberExpression" &&
      callee.type !== "OptionalMemberExpression")
  ) {
    return undefined;
  }
  return {
    owner: unwrapped(callee.object),
    method: memberName(callee),
    computed: callee.computed === true,
  };
}

/** Whether a method chosen at run time is called on what may be the Direct API or a plugin service. */
function computedOnServer(owner: unknown, facts: FileFacts): boolean {
  return (
    mayBeNextly(owner, facts) || mentionsServices(owner, facts.mayHoldServices)
  );
}

/** What the codemod does with `call`, or undefined for a call that is not a server call. */
function decide(
  source: string,
  call: SyntaxNode,
  facts: FileFacts
): Decision | undefined {
  const refused = refusedDefaultListing(call, facts);
  if (refused) return refused;
  const member = calledMember(call);
  if (!member) return undefined;
  const { owner, method } = member;
  // `nextly[operation](...)`: which method runs is decided at run time.
  if (member.computed || method === undefined) {
    return member.computed && computedOnServer(owner, facts)
      ? { kind: "list", reason: "the method it calls is chosen at run time" }
      : undefined;
  }
  const route = directInstance(owner, method);
  if (route && sharedInstance(route.instance, facts)) {
    return sharedEdit(directDecision(source, call), facts);
  }
  const service = certainService(owner, facts);
  if (service !== undefined) {
    return certainServiceDecision(source, call, service, method);
  }
  return (
    (route && directListing(call, method, route, facts)) ??
    serviceListing(call, owner, method, facts)
  );
}

/**
 * `new Nextly(…)`: an instance whose default was trusted unless its options
 * said otherwise. Rewritten only where `Nextly` is imported from Nextly under
 * its own name and given no other value; any other construction of Nextly's
 * class (through an alias, a whole-module import, or a name the file gives
 * another value) is listed. A `Nextly` the file never imports from Nextly is
 * another library's, and left alone.
 */
function constructionDecision(
  source: string,
  node: SyntaxNode,
  facts: FileFacts
): Decision | undefined {
  const callee = unwrapped(node.callee);
  const name = identifierName(callee);
  const fromNextly =
    name !== undefined
      ? facts.nextlyImports.get(name) === "Nextly"
      : memberName(callee) === "Nextly" &&
        facts.nextlyImports.get(identifierName(memberObject(callee)) ?? "") ===
          "*";
  if (!fromNextly) return undefined;
  if (name !== "Nextly" || !givenOnce(name, facts)) {
    return { kind: "list", reason: CONSTRUCTION_UNSURE };
  }
  const args = (node.arguments as SyntaxNode[]) ?? [];
  if (args.length === 0) {
    const end = (node.end as number) - 1;
    // `new Nextly` with no parentheses at all takes them too.
    return {
      kind: "edit",
      edits:
        source[end] === ")"
          ? [{ start: end, end, text: "{ overrideAccess: true }" }]
          : [
              {
                start: node.end as number,
                end: node.end as number,
                text: "({ overrideAccess: true })",
              },
            ],
    };
  }
  const object = objectLiteral(args[0]);
  if (!object || !plainOptions(object)) return OPTIONS_UNREAD;
  const access = accessSaid(object, CONSTRUCTION_ACCESS);
  if (access.said === "stated") return { kind: "leave" };
  if (access.said === "unsure") return unsureListing(access.key);
  return {
    kind: "edit",
    edits: [firstEntry(source, object, "overrideAccess: true")],
  };
}

/** What a run knows of the project beyond the file it rewrites. */
export interface CodemodOptions {
  /**
   * The file that configures the shared instance with `requireNextly(config)`,
   * found by a first pass over the run's files: the shared instance's default
   * is set there, so its calls elsewhere are listed, not rewritten.
   */
  sharedConfiguredIn?: string;
}

/** The parser `parse` reads a file with, for its extension. */
function parserPlugins(file: string): ("typescript" | "jsx")[] {
  if (/\.(tsx)$/.test(file)) return ["typescript", "jsx"];
  if (/\.(ts|mts|cts)$/.test(file)) return ["typescript"];
  return ["jsx"];
}

/**
 * Whether `source` may hand the shared instance a configuration: whether it
 * names `requireNextly`, or a name it imports it under (`import {
 * requireNextly as getCms }`), anywhere but in an import, an export list or
 * an empty call, `requireNextly()`. Read from the parsed file, so a comment or
 * a string naming it is not code. It errs toward yes: a call with arguments,
 * the getter handed on as a value (`const get = requireNextly`), a whole-module
 * import of Nextly read by anything but a plain member (`runtime[name](…)`, or
 * the module handed on), or a file that does not parse all count, since each
 * may configure it, and every call on the shared instance is then listed
 * rather than given trust.
 */
export function configuresSharedInstance(
  source: string,
  file: string,
  parser: typeof parse
): boolean {
  // Neither the getter nor a whole-module import of Nextly can be named
  // without the package's name.
  if (!/nextly/i.test(source)) return false;
  let root: SyntaxNode;
  try {
    root = parser(source, {
      sourceType: "unambiguous",
      plugins: parserPlugins(file),
    }) as unknown as SyntaxNode;
  } catch {
    return true;
  }
  const names = new Set(["requireNextly"]);
  const quiet = new Set<unknown>();
  walk(root, node => {
    for (const id of quietIdentifiers(node)) quiet.add(id);
    const alias = getterAlias(node);
    if (alias !== undefined) names.add(alias);
    const module = wholeModuleImport(node);
    if (module !== undefined) names.add(module);
  });
  // A whole-module import read by a plain member (`runtime.getNextly`) hands
  // out what that member names, which the walk below reads by its own name.
  walk(root, node => {
    const object = memberObject(node);
    if (
      memberName(node) !== undefined &&
      names.has(identifierName(object) ?? "")
    ) {
      quiet.add(object);
    }
  });
  let mentioned = false;
  walk(root, node => {
    const name = identifierName(node);
    if (name !== undefined && names.has(name) && !quiet.has(node)) {
      mentioned = true;
    }
  });
  return mentioned;
}

/** The local name of a whole-module import of Nextly's getters: `runtime` of `import * as runtime from "nextly/runtime"`. */
function wholeModuleImport(node: SyntaxNode): string | undefined {
  if (node.type !== "ImportDeclaration" || node.importKind === "type") {
    return undefined;
  }
  const module = isNode(node.source) ? String(node.source.value) : "";
  if (!GETTER_MODULES.has(module)) return undefined;
  for (const specifier of (node.specifiers as unknown[]) ?? []) {
    if (isNode(specifier) && specifier.type === "ImportNamespaceSpecifier") {
      return identifierName(specifier.local);
    }
  }
  return undefined;
}

/**
 * The identifiers in `node` that hand the shared instance nothing: an import
 * or export specifier's names, and the callee of an empty call (`name()`,
 * `runtime.name()`).
 */
function quietIdentifiers(node: SyntaxNode): unknown[] {
  if (node.type === "ImportSpecifier" || node.type === "ExportSpecifier") {
    return [node.imported, node.local, node.exported];
  }
  if (
    node.type === "ImportNamespaceSpecifier" ||
    node.type === "ImportDefaultSpecifier"
  ) {
    return [node.local];
  }
  if (
    node.type !== "CallExpression" ||
    ((node.arguments as unknown[]) ?? []).length > 0
  ) {
    return [];
  }
  const callee = node.callee;
  if (!isNode(callee)) return [];
  return callee.type === "MemberExpression" && callee.computed !== true
    ? [callee.property]
    : [callee];
}

/** The name an import gives `requireNextly`: `getCms` of `{ requireNextly as getCms }`. */
function getterAlias(node: SyntaxNode): string | undefined {
  if (node.type !== "ImportSpecifier") return undefined;
  return importedName(node) === "requireNextly"
    ? identifierName(node.local)
    : undefined;
}

/**
 * Rewrites the server calls in `source` that relied on trust by default and
 * are certain, and lists the rest. `file` names the file, for the parser's
 * dialect. A file that does not parse comes back unchanged, with nothing
 * rewritten.
 */
export function rewriteCheckedServerCalls(
  source: string,
  file: string,
  parser: typeof parse,
  options: CodemodOptions = {}
): CodemodResult | { unreadable: string } {
  let root: SyntaxNode;
  try {
    root = parser(source, {
      sourceType: "unambiguous",
      plugins: parserPlugins(file),
      createParenthesizedExpressions: true,
    }) as unknown as SyntaxNode;
  } catch (error) {
    return {
      unreadable: error instanceof Error ? error.message : String(error),
    };
  }
  const facts: FileFacts = {
    ...factsOf(root),
    ...(options.sharedConfiguredIn === undefined
      ? {}
      : { sharedConfiguredIn: options.sharedConfiguredIn }),
  };
  const edits: Edit[] = [];
  const rewritten: CallSite[] = [];
  const unrewritable: CallSite[] = [];
  walk(root, node => {
    const construction = node.type === "NewExpression";
    if (
      !construction &&
      node.type !== "CallExpression" &&
      node.type !== "OptionalCallExpression"
    ) {
      return;
    }
    const decision = construction
      ? constructionDecision(source, node, facts)
      : decide(source, node, facts);
    if (!decision || decision.kind === "leave") return;
    const at = node.loc?.start ?? { line: 0, column: 0 };
    const site = {
      line: at.line,
      column: at.column + 1,
      call: construction ? "new Nextly" : calleeText(source, node),
    };
    if (decision.kind === "list") {
      unrewritable.push({ ...site, reason: decision.reason });
      return;
    }
    edits.push(...decision.edits);
    rewritten.push(site);
  });
  // From the end, so each edit's offsets still hold when it is made. Every
  // edit replaces a leaf or inserts, so no two overlap.
  let output = source;
  for (const edit of [...edits].sort((a, b) => b.start - a.start)) {
    output = output.slice(0, edit.start) + edit.text + output.slice(edit.end);
  }
  return { output, rewritten, unrewritable };
}
