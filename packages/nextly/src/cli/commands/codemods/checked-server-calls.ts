/**
 * The `checked-server-calls` report: finds the server calls in a site's own
 * code that may have relied on the trusted default, so a person decides each
 * one. It changes no file.
 *
 * Server calls are now checked unless they ask for trust: a Direct API call
 * that passes no `overrideAccess`, and a plugin service call that passes no
 * `as`, are judged by the access rules, and as a visitor when they name
 * nobody. Whether a given call must keep bypassing them is the author's call
 * to make. A rewrite cannot make it: the shared instance and an instance a
 * site or a request holds share one type, so no reading of the code tells a
 * call that was trusted from one that was already checked, and trust added to
 * the second would widen what it may do.
 *
 * So it reports, and errs toward reporting: a call is listed wherever it may
 * be such a call, read loosely by its names. A false report costs a look; a
 * missed one would leave a call refused after the upgrade with nothing said.
 * A call whose options already say who it is made as (a literal
 * `overrideAccess`, `as` or `principal`) relied on no default, and is not
 * listed.
 *
 * Pure: text in, the calls found out.
 *
 * @module cli/commands/codemods/checked-server-calls
 */
import type { parse } from "@babel/parser";

import type { PluginVersionsService } from "../../../plugins/plugin-context";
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

/** One call the report names. */
export interface CallSite {
  line: number;
  column: number;
  /** The call as written, up to its arguments: `nextly.find`, `ctx.services.collections.createEntry`. */
  call: string;
  /** What to do about it, for the person deciding. */
  edit: string;
}

/** What one file came to. */
export interface FileFindings {
  calls: CallSite[];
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
 * by it (a person's notices and a private file always name their caller, and
 * `fields` answers for the caller it is given, trusted or not),
 * `access` asks about a person it names and takes no access options, and
 * `forms` runs as a visitor whatever its options say, passing neither trust
 * nor a user on, so trust on its calls would change nothing. Their calls are
 * not listed.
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
  "webhooks",
  "workflows",
]);

/** The Direct API namespaces the default does not judge (see {@link DIRECT_NAMESPACES}): their calls are not listed. */
const UNJUDGED_NAMESPACES: ReadonlySet<string> = new Set([
  "access",
  "fields",
  "files",
  "forms",
  "jobs",
  "notices",
  "principals",
]);

/**
 * The keys a Direct API namespace is read by: each judged namespace, and
 * `folders` and `settings`, the namespaces inside `media` and `workflows`.
 */
const NAMESPACE_KEYS: ReadonlySet<string> = new Set([
  ...DIRECT_NAMESPACES,
  "folders",
  "settings",
]);

/**
 * The Direct API methods no other common object has: a call of one is listed
 * whatever it is made on.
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
  // The media reads of stored records are checked as the writes are.
  media: { ...MEDIA_OPTIONS_AT, ...MEDIA_READ_OPTIONS_AT },
  users: USER_OPTIONS_AT,
};

/** The plugin services whose calls the default decides: those above, and the history service. */
const SERVICES: ReadonlySet<string> = new Set([
  ...Object.keys(SERVICE_OPTIONS_AT),
  "versions",
]);

/** The history service's methods, held to its type so a renamed one fails here. */
const VERSION_METHODS = [
  "list",
  "get",
  "getAutosave",
  "pendingEditRows",
  "listEvents",
  "setLabel",
  "deleteWorkingDraft",
  "autosave",
  "restore",
] as const satisfies readonly (keyof PluginVersionsService)[];

/** Every method of a service the default decides, whichever service: those in {@link SERVICE_OPTIONS_AT}, and the history service's. */
const SERVICE_METHODS: ReadonlySet<string> = new Set([
  ...Object.values(SERVICE_OPTIONS_AT).flatMap(table => Object.keys(table)),
  ...VERSION_METHODS,
]);

/**
 * The collection service's methods no other API is likely to share, by which
 * it is known when handed on without `.services` in front of it.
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

/** What to do about a Direct API call. */
export const DIRECT_EDIT =
  "add `overrideAccess: true` if this call must keep bypassing access rules; otherwise it now runs as a visitor (or as the `user` it names)";

/** What to do about a plugin service call. */
export const SERVICE_EDIT =
  'add `as: "system"` to its options if this call must keep bypassing access rules; otherwise it now runs as a visitor (or as the `user` it names)';

/** What to do about an instance of one's own. */
/**
 * What the report promises, said at its end: the call forms it finds, and
 * what happens to a call written any other way. It follows no further forms,
 * on purpose; the run-time refusal names the fix for the rest.
 */
export const REPORT_BOUNDS =
  "The report finds calls made on the shared instance, a name given it, one of its namespaces or a plugin's services (`nextly`, `getNextly()`, `requireNextly()`, `req.nextly`, `deps.nextly`, `ctx.services`), and `new Nextly(...)` and `requireNextly(...)` defaults. " +
  "Any other call that relied on the old trusted default is refused when it runs, with an error that names the fix.";

export const CONSTRUCTION_EDIT =
  "add `overrideAccess: true` to its options if this instance must keep bypassing access rules; otherwise its calls now run as a visitor (or as the `user` it names)";

/** Why each `requireNextly` default the shared instance refuses is listed. */
const SHARED_DEFAULT_EDITS = {
  trust:
    "`requireNextly({ overrideAccess: true })` now throws `INVALID_INPUT`: the shared instance cannot be trusted as a whole. Take the trust off here, and add `overrideAccess: true` to each call that must keep bypassing access rules, or make an instance of your own with `new Nextly({ overrideAccess: true })`",
  person:
    "`requireNextly({ user })` and `requireNextly({ actor })` now throw `INVALID_INPUT`: the shared instance cannot act as one person for every caller. Pass `user` on each call made as the person, or make an instance of your own with `new Nextly({ user })`",
  unread:
    "`requireNextly(defaults)` now throws `INVALID_INPUT` where the defaults set `overrideAccess: true`, a `user` or an `actor`: check them, and pass trust or the person on each call, or make an instance of your own with `new Nextly(defaults)`",
} as const;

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
  return identifierName(node.property);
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

/** The names a binding pattern gives a value: `a`, `a = b`, `...a`, `[a]`, `{ a: { b } }`. */
function namesOf(pattern: unknown): string[] {
  if (!isNode(pattern)) return [];
  switch (pattern.type) {
    case "Identifier":
      return [pattern.name as string];
    case "AssignmentPattern":
      return namesOf(pattern.left);
    case "RestElement":
      return namesOf(pattern.argument);
    case "TSParameterProperty":
      return namesOf(pattern.parameter);
    case "ArrayPattern":
      return ((pattern.elements as unknown[]) ?? []).flatMap(namesOf);
    case "ObjectPattern":
      return ((pattern.properties as unknown[]) ?? []).flatMap(property =>
        isNode(property)
          ? namesOf(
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
  "ClassPrivateMethod",
]);

/** The plain type name a parameter is declared with: `PluginContext` of `(ctx: PluginContext) => …`. */
function typeNameOf(id: unknown): string | undefined {
  if (!isNode(id)) return undefined;
  const annotation = id.typeAnnotation;
  const type = isNode(annotation) ? annotation.typeAnnotation : undefined;
  if (!isNode(type) || type.type !== "TSTypeReference") return undefined;
  return identifierName(type.typeName);
}

/** The functions a plugin's definition holds, in its objects and lists: the hooks Nextly calls with the context. */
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

/** Whether `module` is one of the site's own, not a package: a relative or absolute path, or a path alias. */
function siteModule(module: string): boolean {
  return /^(\.|\/|@\/|~\/|#)/.test(module);
}

/** What one file says of itself, read once, loosely, from its syntax. */
interface FileFacts {
  /** The names it imports from Nextly's own modules, each with the name it imports. */
  nextlyImports: ReadonlyMap<string, string>;
  /** The names it imports from a module other than Nextly's or the site's: another library's. */
  otherImports: ReadonlySet<string>;
  /** The values it imports from a module of the site's own: `cms` of `import { cms } from "@/lib/cms"`. */
  siteImports: ReadonlySet<string>;
  /** Names that may hold the Direct API. */
  mayHoldNextly: ReadonlySet<string>;
  /** Names that may hold a plugin's context, its services, or one of them. */
  mayHoldServices: ReadonlySet<string>;
  /** Names that may hold one of the Direct API's namespaces: `media` of `const media = nextly.media`. */
  mayHoldNamespace: ReadonlySet<string>;
}

/** The {@link FileFacts} of the file `root`. */
function factsOf(root: SyntaxNode): FileFacts {
  const nextlyImports = new Map<string, string>();
  const otherImports = new Set<string>();
  const siteImports = new Set<string>();
  walk(root, node => {
    if (node.type !== "ImportDeclaration" || node.importKind === "type") return;
    const module = isNode(node.source) ? String(node.source.value) : "";
    for (const specifier of (node.specifiers as unknown[]) ?? []) {
      const local = isNode(specifier)
        ? identifierName(specifier.local)
        : undefined;
      if (local === undefined || !isNode(specifier)) continue;
      if (GETTER_MODULES.has(module)) {
        nextlyImports.set(local, importedAs(specifier));
      } else if (siteModule(module)) {
        siteImports.add(local);
      } else {
        otherImports.add(local);
      }
    }
  });
  return {
    nextlyImports,
    otherImports,
    siteImports,
    ...mayHold(root, nextlyImports),
  };
}

/** The name an import specifier brings in: `*` for a whole module, `default` for a default. */
function importedAs(specifier: SyntaxNode): string {
  if (specifier.type === "ImportNamespaceSpecifier") return "*";
  if (specifier.type === "ImportDefaultSpecifier") return "default";
  const imported = specifier.imported;
  return (
    identifierName(imported) ?? (isNode(imported) ? String(imported.value) : "")
  );
}

/** A value given to names: `const { a, b } = from`, `a = from`, `for (const a of from)`. */
interface Flow {
  names: string[];
  /** The pattern the names are written in, for what each key is taken out as. */
  pattern: unknown;
  from: unknown;
}

/** The names that may hold the instance or the services, as {@link mayHold} grows them. */
interface Held {
  mayHoldNextly: Set<string>;
  mayHoldServices: Set<string>;
  mayHoldNamespace: Set<string>;
}

/**
 * The names that may hold the Direct API or a plugin's services, read loosely
 * across the file and by name alone: a name given a value that mentions
 * either, and so on through names given such a name, until nothing new is
 * found; a parameter named `nextly`, typed `Nextly` or `PluginContext`, or of
 * a hook a `definePlugin(…)` definition holds; and what `{ nextly }` or
 * `{ services }` is taken out as. It only ever adds calls to the report.
 */
function mayHold(
  root: SyntaxNode,
  nextlyImports: ReadonlyMap<string, string>
): Held {
  const held: Held = {
    mayHoldNextly: new Set<string>(),
    mayHoldServices: new Set<string>(),
    mayHoldNamespace: new Set<string>(),
  };
  const flows: Flow[] = [];
  walk(root, node => {
    holdByKey(node, held);
    holdByParam(node, held);
    holdByHook(node, held);
    const flow = flowOf(node);
    if (flow !== undefined) flows.push(flow);
  });
  while (spread(flows, held, nextlyImports)) {
    // Each pass adds the names given a name the last pass added.
  }
  return held;
}

/** `{ nextly: api }` and `{ services: s }` taken out of anything hold what their key says. */
function holdByKey(node: SyntaxNode, held: Held): void {
  if (node.type !== "ObjectProperty" || node.computed === true) return;
  const key = identifierName(node.key);
  if (key === "nextly") addAll(held.mayHoldNextly, namesOf(node.value));
  if (key === "services") addAll(held.mayHoldServices, namesOf(node.value));
}

/** A parameter named `nextly` or typed `Nextly` may hold an instance; one typed `PluginContext`, a context. */
function holdByParam(node: SyntaxNode, held: Held): void {
  if (!FUNCTION_TYPES.has(node.type)) return;
  for (const param of (node.params as unknown[]) ?? []) {
    const type = typeNameOf(param);
    for (const name of namesOf(param)) {
      if (name === "nextly" || type === "Nextly") held.mayHoldNextly.add(name);
      if (type === "PluginContext") held.mayHoldServices.add(name);
    }
  }
}

/** The parameters of the hooks a `definePlugin(…)` call holds may hold the plugin's context. */
function holdByHook(node: SyntaxNode, held: Held): void {
  if (node.type !== "CallExpression") return;
  const callee = unwrapped(node.callee);
  if ((identifierName(callee) ?? memberName(callee)) !== "definePlugin") return;
  for (const hook of ((node.arguments as unknown[]) ?? []).flatMap(
    definitionHooks
  )) {
    addAll(
      held.mayHoldServices,
      ((hook.params as unknown[]) ?? []).flatMap(namesOf)
    );
  }
}

/** The value `node` gives names: a declaration's, an assignment's, or a loop's. */
function flowOf(node: SyntaxNode): Flow | undefined {
  if (node.type === "VariableDeclarator" && node.init != null) {
    return { names: namesOf(node.id), pattern: node.id, from: node.init };
  }
  if (node.type === "AssignmentExpression") {
    return { names: namesOf(node.left), pattern: node.left, from: node.right };
  }
  if (node.type === "ForOfStatement" || node.type === "ForInStatement") {
    const left = node.left;
    const names =
      isNode(left) && left.type === "VariableDeclaration"
        ? ((left.declarations as unknown[]) ?? []).flatMap(declarator =>
            isNode(declarator) ? namesOf(declarator.id) : []
          )
        : namesOf(left);
    return { names, pattern: left, from: node.right };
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
  for (const flow of flows) {
    const { names, from } = flow;
    const nextly = mentionsNextly(from, nextlyImports, held.mayHoldNextly);
    const services = mentionsServices(from, held.mayHoldServices);
    if (nextly && addAll(held.mayHoldNextly, names)) grew = true;
    if (services && addAll(held.mayHoldServices, names)) grew = true;
    const namespaces = namespaceNames(flow, held, nextlyImports);
    if (addAll(held.mayHoldNamespace, namespaces)) grew = true;
  }
  return grew;
}

/**
 * The names a flow gives a Direct API namespace: every name, where the value
 * is a namespace read off what may be the instance (`nextly.media`,
 * `media.folders`) or a name that may already hold one; and where it is taken
 * out of what may be the instance (`const { media: m } = nextly`), the names
 * its namespace keys are taken out as.
 */
function namespaceNames(
  flow: Flow,
  held: Held,
  nextlyImports: ReadonlyMap<string, string>
): string[] {
  const from = unwrapped(flow.from);
  const key = memberName(from);
  const name = identifierName(from);
  const offInstance = (value: unknown): boolean =>
    mentionsNextly(value, nextlyImports, held.mayHoldNextly);
  if (
    (key !== undefined &&
      NAMESPACE_KEYS.has(key) &&
      offInstance(memberObject(from))) ||
    (name !== undefined && held.mayHoldNamespace.has(name))
  ) {
    return flow.names;
  }
  return offInstance(from) ? namespaceKeyNames(flow.pattern) : [];
}

/**
 * The names an object pattern takes its namespace keys out as: `m` of
 * `{ media: m }`, and those of a quoted or computed key, which may be one.
 */
function namespaceKeyNames(pattern: unknown): string[] {
  if (!isNode(pattern) || pattern.type !== "ObjectPattern") return [];
  return ((pattern.properties as unknown[]) ?? []).flatMap(property => {
    if (!isNode(property) || property.type !== "ObjectProperty") return [];
    const key = property.key;
    const name =
      property.computed === true
        ? undefined
        : (identifierName(key) ?? (isNode(key) ? String(key.value) : ""));
    return name === undefined || NAMESPACE_KEYS.has(name)
      ? namesOf(property.value)
      : [];
  });
}

/**
 * Whether `value` mentions the Direct API anywhere in it: the name `nextly`
 * (`req.nextly` and `deps.nextly` included), a getter by name, the `Nextly`
 * class, a value imported from Nextly that may hand out the instance, or a
 * name that may hold one.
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
    if (name === undefined) return;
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
  // `nextly.forms.find(…)`: a namespace's own `find`, which the default does
  // not judge, not the instance's.
  if (namespace !== undefined && UNJUDGED_NAMESPACES.has(namespace)) {
    return undefined;
  }
  return DIRECT_METHODS.has(method)
    ? { instance: owner, ofNamespace: false }
    : undefined;
}

/**
 * A call on a name that may hold a Direct API namespace (`media` of
 * `const media = nextly.media`): any of its methods, made on the instance
 * the name was taken from.
 */
function heldNamespace(
  owner: unknown,
  facts: FileFacts
): { instance: unknown; ofNamespace: boolean } | undefined {
  const name = identifierName(owner);
  return name !== undefined && facts.mayHoldNamespace.has(name)
    ? { instance: owner, ofNamespace: true }
    : undefined;
}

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

/** The options an object literal writes under plain keys, each with its value. */
function optionValues(object: SyntaxNode): Map<string, unknown> {
  const values = new Map<string, unknown>();
  for (const property of (object.properties as unknown[]) ?? []) {
    if (!isNode(property) || property.type !== "ObjectProperty") continue;
    const name =
      property.computed === true ? undefined : identifierName(property.key);
    if (name !== undefined) values.set(name, property.value);
  }
  return values;
}

/**
 * Whether a value cannot be undefined when the call runs: only an object
 * written in place or one built with `new`. Anything else (a name, a member
 * read, a call, an `await`, `void`, `null`, a choice or a sequence) may be
 * undefined or empty, and then the call follows the default, so it is
 * reported.
 */
function surelyDefined(value: unknown): boolean {
  const plain = unwrapped(value);
  return (
    isNode(plain) &&
    (plain.type === "ObjectExpression" || plain.type === "NewExpression")
  );
}

/** Whether a value is the literal `kind` (`BooleanLiteral`, `StringLiteral`). */
function isLiteral(value: unknown, kind: string): boolean {
  const plain = unwrapped(value);
  return isNode(plain) && plain.type === kind;
}

/**
 * Whether the options at `at` already say who the call is made as, so it
 * relied on no default: a literal `overrideAccess` (or `as` on a plugin
 * service), or a `principal` that cannot be undefined.
 */
function statesAccess(
  call: SyntaxNode,
  at: number,
  key: "overrideAccess" | "as"
): boolean {
  const object = objectLiteral(((call.arguments as unknown[]) ?? [])[at]);
  // A spread or a key that is not a plain name may set the option to
  // anything, `undefined` included, whatever the literal beside it says.
  if (!object || !plainOptions(object)) return false;
  const values = optionValues(object);
  const kind = key === "as" ? "StringLiteral" : "BooleanLiteral";
  return (
    (values.has(key) && isLiteral(values.get(key), kind)) ||
    (values.has("principal") && surelyDefined(values.get("principal")))
  );
}

/** Whether every property of an options literal is a plain `key: value` or `key`, read as written. */
function plainOptions(object: SyntaxNode): boolean {
  return ((object.properties as unknown[]) ?? []).every(
    property =>
      isNode(property) &&
      property.type === "ObjectProperty" &&
      property.computed !== true &&
      identifierName(property.key) !== undefined
  );
}

/** Whether a call's options name a collection or a Single: `{ collection }`, `{ slug }`. */
function namesTarget(call: SyntaxNode): boolean {
  const object = objectLiteral(((call.arguments as unknown[]) ?? [])[0]);
  if (!object) return false;
  return ((object.properties as unknown[]) ?? []).some(property => {
    if (!isNode(property) || property.type !== "ObjectProperty") return false;
    const key = property.key;
    const name = identifierName(key) ?? (isNode(key) ? key.value : undefined);
    return name === "collection" || name === "slug";
  });
}

/** Whether `node` may be the Direct API, read loosely. */
function mayBeNextly(node: unknown, facts: FileFacts): boolean {
  return mentionsNextly(node, facts.nextlyImports, facts.mayHoldNextly);
}

/**
 * Whether `owner.method(…)` may be a Direct API call: a method only the
 * Direct API has, any of its methods on a value that may be the instance or
 * whose options name a collection or a Single, and a namespace's method on
 * such a value, a value of the site's own module or what any function returns.
 * `items.find(fn)` is not one.
 */
function mayBeDirect(
  call: SyntaxNode,
  method: string,
  route: { instance: unknown; ofNamespace: boolean },
  facts: FileFacts
): boolean {
  if (statesAccess(call, 0, "overrideAccess")) return false;
  if (route.ofNamespace) {
    const name = identifierName(route.instance);
    return (
      mayBeNextly(route.instance, facts) ||
      callOf(route.instance) !== undefined ||
      (name !== undefined && facts.siteImports.has(name))
    );
  }
  return (
    DISTINCT_DIRECT_METHODS.has(method) ||
    namesTarget(call) ||
    mayBeNextly(route.instance, facts)
  );
}

/**
 * Whether `owner.method(…)` may be a plugin service call: a service method on
 * `.services.<service>` of anything, on a name that may hold the context,
 * the services or one of them, and the collection service's own methods on a
 * value named `collections`.
 */
function mayBeService(
  call: SyntaxNode,
  owner: unknown,
  method: string,
  facts: FileFacts
): boolean {
  if (
    !offServices(owner, method, facts) &&
    !heldService(owner, method, facts) &&
    !collectionsHandedOn(owner, method)
  ) {
    return false;
  }
  const at = optionsAt(memberName(owner), method);
  return at === undefined || !statesAccess(call, at, "as");
}

/** `<anything>.services.<service>.method(…)`, or off a name that may hold the services. */
function offServices(
  owner: unknown,
  method: string,
  facts: FileFacts
): boolean {
  const service = memberName(owner);
  if (service === undefined || !SERVICES.has(service)) return false;
  if (!mentionsServices(memberObject(owner), facts.mayHoldServices)) {
    return false;
  }
  return service === "versions"
    ? (VERSION_METHODS as readonly string[]).includes(method)
    : Object.hasOwn(SERVICE_OPTIONS_AT[service] ?? {}, method);
}

/** `files.findById(…)`, where `files` may hold a service. */
function heldService(
  owner: unknown,
  method: string,
  facts: FileFacts
): boolean {
  const name = identifierName(owner);
  return (
    name !== undefined &&
    facts.mayHoldServices.has(name) &&
    SERVICE_METHODS.has(method)
  );
}

/** `deps.collections.updateEntry(…)`: likely the collection service handed on. */
function collectionsHandedOn(owner: unknown, method: string): boolean {
  const name = memberName(owner) ?? identifierName(owner);
  return name === "collections" && COLLECTION_OWN_METHODS.has(method);
}

/** Where `service`'s `method` takes its options, where the table says. */
function optionsAt(
  service: string | undefined,
  method: string
): number | undefined {
  if (service === undefined || !Object.hasOwn(SERVICE_OPTIONS_AT, service)) {
    return undefined;
  }
  return SERVICE_OPTIONS_AT[service][method];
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

/**
 * What to do about `requireNextly(defaults)` that now throws before any call
 * runs: the shared instance refuses trust, a `user` and an `actor` as its
 * default. Reported where the defaults ask for any of them, or may.
 */
function sharedDefaultEdit(
  call: SyntaxNode,
  facts: FileFacts
): string | undefined {
  if (!callsRequireNextly(call, facts)) return undefined;
  const options = ((call.arguments as unknown[]) ?? [])[0];
  if (options === undefined) return undefined;
  const object = objectLiteral(options);
  return object ? refusedDefaultEdit(object) : SHARED_DEFAULT_EDITS.unread;
}

/** Whether `call` calls `requireNextly`, by its own name or one it is imported under. */
function callsRequireNextly(call: SyntaxNode, facts: FileFacts): boolean {
  const callee = unwrapped(call.callee);
  const name = identifierName(callee) ?? memberName(callee);
  if (name === undefined) return false;
  return (
    name === "requireNextly" ||
    facts.nextlyImports.get(name) === "requireNextly"
  );
}

/** What to do about defaults written as a literal: one the shared instance refuses, or one it cannot read. */
function refusedDefaultEdit(object: SyntaxNode): string | undefined {
  const values = optionValues(object);
  if (values.has("user") || values.has("actor")) {
    return SHARED_DEFAULT_EDITS.person;
  }
  if (values.has("overrideAccess") && !isFalse(values.get("overrideAccess"))) {
    return SHARED_DEFAULT_EDITS.trust;
  }
  // A spread, a method, or a quoted or computed key may set any of them too.
  return plainOptions(object) ? undefined : SHARED_DEFAULT_EDITS.unread;
}

/** Whether a value is the literal `false`. */
function isFalse(value: unknown): boolean {
  const plain = unwrapped(value);
  return (
    isNode(plain) && plain.type === "BooleanLiteral" && plain.value === false
  );
}

/** What to do about `call`, or undefined for a call the report does not name. */
function editFor(call: SyntaxNode, facts: FileFacts): string | undefined {
  const refused = sharedDefaultEdit(call, facts);
  if (refused) return refused;
  const member = calledMember(call);
  if (!member) return undefined;
  const { owner, method } = member;
  // `nextly[operation](...)`: which method runs is decided at run time.
  if (member.computed) {
    if (mayBeNextly(owner, facts)) {
      return `the method it calls is chosen at run time: ${DIRECT_EDIT}`;
    }
    return mentionsServices(owner, facts.mayHoldServices)
      ? `the method it calls is chosen at run time: ${SERVICE_EDIT}`
      : undefined;
  }
  if (method === undefined) return undefined;
  const route = directInstance(owner, method) ?? heldNamespace(owner, facts);
  if (route && mayBeDirect(call, method, route, facts)) return DIRECT_EDIT;
  return mayBeService(call, owner, method, facts) ? SERVICE_EDIT : undefined;
}

/**
 * Whether `new …` may build Nextly's own class: `Nextly`, by any name it is
 * imported from Nextly under or through a whole-module import of it, or the
 * name `Nextly` where the file imports it from no other library.
 */
function mayBuildNextly(node: SyntaxNode, facts: FileFacts): boolean {
  const callee = unwrapped(node.callee);
  const name = identifierName(callee);
  if (name !== undefined) {
    if (facts.nextlyImports.get(name) === "Nextly") return true;
    return name === "Nextly" && !facts.otherImports.has(name);
  }
  if (memberName(callee) !== "Nextly") return false;
  const module = identifierName(memberObject(callee));
  return module !== undefined && facts.nextlyImports.get(module) === "*";
}

/** What to do about `new Nextly(…)`, or undefined where its options already say. */
function constructionEdit(
  node: SyntaxNode,
  facts: FileFacts
): string | undefined {
  if (!mayBuildNextly(node, facts)) return undefined;
  return statesAccess(node, 0, "overrideAccess")
    ? undefined
    : CONSTRUCTION_EDIT;
}

/** The parser `parse` reads a file with, for its extension. */
function parserPlugins(file: string): ("typescript" | "jsx")[] {
  if (/\.(tsx)$/.test(file)) return ["typescript", "jsx"];
  if (/\.(ts|mts|cts)$/.test(file)) return ["typescript"];
  return ["jsx"];
}

/** The call's callee as written, for the report. */
function calleeText(source: string, node: SyntaxNode): string {
  const callee = node.callee as SyntaxNode;
  const text = source
    .slice(callee.start as number, callee.end as number)
    .replace(/\s+/g, " ");
  return node.type === "NewExpression" ? `new ${text}` : text;
}

/**
 * The server calls in `source` that may have relied on the trusted default,
 * each with what to do about it. `file` names the file, for the parser's
 * dialect. A file that does not parse is reported as unreadable.
 */
export function findCheckedServerCalls(
  source: string,
  file: string,
  parser: typeof parse
): FileFindings | { unreadable: string } {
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
  const facts = factsOf(root);
  const calls: CallSite[] = [];
  walk(root, node => {
    let edit: string | undefined;
    if (node.type === "NewExpression") {
      edit = constructionEdit(node, facts);
    } else if (
      node.type === "CallExpression" ||
      node.type === "OptionalCallExpression"
    ) {
      edit = editFor(node, facts);
    }
    if (edit === undefined) return;
    const at = node.loc?.start ?? { line: 0, column: 0 };
    calls.push({
      line: at.line,
      column: at.column + 1,
      call: calleeText(source, node),
      edit,
    });
  });
  return { calls };
}
