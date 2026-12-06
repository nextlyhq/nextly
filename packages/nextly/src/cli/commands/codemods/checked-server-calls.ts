/**
 * The `checked-server-calls` codemod: spells out the trust a site's own code
 * relied on when server calls were trusted by default.
 *
 * Server calls are now checked unless they ask for trust: a Direct API call
 * that passes no `overrideAccess`, and a plugin service call that passes no
 * `as`, are judged by the access rules, and as a visitor when they name
 * nobody. Code written before that relied on the old default. This rewrites
 * each such call so it behaves exactly as it did:
 *
 * - a Direct API call gains `overrideAccess: true` as the FIRST option, so an
 *   option the call already sets, or spreads in, still wins as it did over
 *   the old default; an options value held in a variable is spread after it
 *   (`{ overrideAccess: true, ...args }`); a call with no options gets them;
 * - a plugin service call (`ctx.services.collections`, `ctx.services.media`)
 *   with no options, or options naming no `as`, `user` or person, gains
 *   `as: "system"`.
 *
 * What it cannot rewrite without changing what the code means is listed, not
 * guessed at: a method chosen at run time, arguments spread into the call,
 * plugin service options held in a variable or naming a `user` with no `as`
 * (a user absent at run time ran as the system before, and an `as` in front
 * of a present one would make it trusted), `ctx.services.versions` calls
 * (whose options sit in no one place), and the collection service's own
 * methods on an object that is not reached through `.services`.
 *
 * Which calls it reads as server calls: methods of an expression named
 * `nextly` (`nextly.find`, `req.nextly.find`, `t.nextly.users.find`), of
 * `getNextly()`, `getCachedNextly()`, `requireNextly()` and
 * `getNextlyInstance()`, of a name a file binds to one of those or declares
 * as `Nextly`; and the services reached through `.services`, or bound from
 * it (`const { collections } = ctx.services`). Calls made through any other
 * name, or a method taken off the instance (`const { find } = nextly`), are
 * neither rewritten nor listed: review them by hand. Only methods whose
 * access the default decides are touched.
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
 * The Direct API methods no other common object has, so a call of one on the
 * result of a function the codemod does not know (`(await instance()).findByID`)
 * is listed: it is most likely made on the Direct API.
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
  // The media reads of stored records are checked as the writes are, so a
  // plugin's read takes the same option.
  media: { ...MEDIA_OPTIONS_AT, ...MEDIA_READ_OPTIONS_AT },
  users: USER_OPTIONS_AT,
};

/** A text change: the range `[start, end)` replaced by `text`. */
interface Edit {
  start: number;
  end: number;
  text: string;
}

/** The node an expression stands for, past parentheses-free wrappers that change no value. */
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

/** `node` as a call, past `await` and parentheses, or undefined. */
function callOf(node: unknown): SyntaxNode | undefined {
  const call = unwrapped(node);
  if (!isNode(call)) return undefined;
  return call.type === "CallExpression" ||
    call.type === "OptionalCallExpression"
    ? call
    : undefined;
}

/** The name a call's callee is known by: `getNextly`, `site.getNextly`. */
function calleeName(call: SyntaxNode): string | undefined {
  const callee = unwrapped(call.callee);
  if (isNode(callee) && callee.type === "Identifier") {
    return callee.name as string;
  }
  return memberName(callee);
}

/**
 * Which getter `call` calls, if any, through the file's {@link Getters}: a
 * plain name the file imports one under, or a getter of a whole-module
 * import of Nextly (`runtime.requireNextly()`). Another object's `getNextly`
 * is not one.
 */
function getterName(call: SyntaxNode, getters: Getters): string | undefined {
  const callee = unwrapped(call.callee);
  if (isNode(callee) && callee.type === "Identifier") {
    return getters.names.get(callee.name as string);
  }
  const name = memberName(callee);
  const module = isNode(callee) ? nameOf(unwrapped(callee.object)) : undefined;
  return name !== undefined &&
    NEXTLY_GETTERS.has(name) &&
    module !== undefined &&
    getters.modules.has(module)
    ? name
    : undefined;
}

/**
 * Whether `node` calls a function that hands out the Direct API, and how:
 * `shared` for the shared instance as it stands, `configured` for
 * `requireNextly(config)`, whose instance's default is set where it was first
 * built, which this file cannot see.
 */
function getterCall(
  node: unknown,
  getters: Getters
): "shared" | "configured" | undefined {
  const call = callOf(node);
  const name = call ? getterName(call, getters) : undefined;
  if (name === undefined) return undefined;
  const args = (call!.arguments as unknown[]) ?? [];
  return name === "requireNextly" && args.length > 0 ? "configured" : "shared";
}

/** Whether `node` is the Direct API: a getter's call, a name bound to one, or anything named `nextly`. */
function isNextly(node: unknown, bound: Bound): boolean {
  const value = unwrapped(node);
  if (!isNode(value)) return false;
  if (value.type === "Identifier")
    return bound.nextly.has(value.name as string);
  if (memberName(value) === "nextly") return onRequest(value.object);
  return getterCall(value, bound.getters) === "shared";
}

/**
 * Whether `node` is a request, whose `nextly` a hook is handed: `req`,
 * `request`, or any `.req`. Another object's `nextly` was passed in, and may
 * be an instance whose default the codemod cannot see.
 */
function onRequest(node: unknown): boolean {
  const value = unwrapped(node);
  const name =
    isNode(value) && value.type === "Identifier"
      ? (value.name as string)
      : memberName(value);
  return name === "req" || name === "request";
}

/** Whether `id` is declared with the type `Nextly`: `(api: Nextly) => …`. */
function typedNextly(id: SyntaxNode): boolean {
  return typeNameOf(id) === "Nextly";
}

/** The plain type name `id` is declared with: `Nextly` of `(api: Nextly) => …`. */
function typeNameOf(id: SyntaxNode): string | undefined {
  const annotation = id.typeAnnotation;
  const type = isNode(annotation) ? annotation.typeAnnotation : undefined;
  if (!isNode(type) || type.type !== "TSTypeReference") return undefined;
  const name = type.typeName;
  return isNode(name) && name.type === "Identifier"
    ? (name.name as string)
    : undefined;
}

/** The names a file binds, and to what. */
interface Bound {
  /** Names of the shared Direct API: `nextly`, `const api = await getNextly()`. */
  nextly: Set<string>;
  /**
   * Names only declared `Nextly` (`(api: Nextly) => …`): an instance, but not
   * known to be the shared one, whose default an instance of its own may set.
   */
  typed: Set<string>;
  /** Names given `requireNextly(config)`: an instance whose default is set elsewhere. */
  configured: Set<string>;
  /**
   * Names holding a `nextly` passed in on something other than a request
   * (`const api = deps.nextly`): another library's member, or an instance of
   * the site's own, so their calls are listed, as `deps.nextly.find(…)` is.
   */
  passed: Set<string>;
  /** Names of a plugin service, by which: `const { collections } = ctx.services`. */
  services: Map<string, string>;
  /**
   * Names taken out of `.services` with a default
   * (`const { media = fallback } = ctx.services`): they may hold the
   * default, which is not Nextly's, so their calls are listed.
   */
  defaulted: Set<string>;
  /**
   * Second names for a plugin's services container (`const s = ctx.services`,
   * `const { services: s } = ctx`): a service reached off one is read as one
   * reached off `ctx.services`.
   */
  containers: Set<string>;
  /**
   * Names known to hold a plugin's own context: one typed `PluginContext`, a
   * parameter of a function inside `definePlugin(…)`, or a name given one.
   * A service is rewritten only where it is reached off one of these.
   */
  contexts: Set<string>;
  /** Second names for the services container known to be a plugin's context's. */
  provenContainers: Set<string>;
  /** Names of a plugin service taken off a container known to be a plugin's context's. */
  provenServices: Set<string>;
  /**
   * Names bound to the Direct API somewhere in the file that also name
   * something else in it (a parameter, another value, another import). The
   * file is read as a whole, not scope by scope, so which one a call reaches
   * is not known here: its calls are listed, never rewritten.
   */
  ambiguous: Set<string>;
  /**
   * Names bound to what a function of the file's own returns
   * (`const api = await getCms()`), by that function's name: possibly the
   * Direct API, which the codemod cannot see.
   */
  unknown: Map<string, string>;
  /** Names a Direct API namespace was taken off into: `const { users } = nextly`. */
  namespaces: Set<string>;
  /** The file that configures the shared instance with `requireNextly(config)`, if any. */
  sharedConfiguredIn?: string;
  /** The names the Nextly class is reached by in the file. */
  constructors: Constructors;
  /** The names the getters are called by in the file. */
  getters: Getters;
  /**
   * Whether the file imports from one of Nextly's packages, as a plugin's
   * does. Only there is a `.services` read as a plugin's `ctx.services`.
   */
  importsFromNextly: boolean;
  /**
   * Values the file imports from a module other than Nextly's, by the module:
   * `cms` of `import { cms } from "@/lib/cms"`, which may be the shared
   * instance exported under a name of the site's own.
   */
  imported: Map<string, string>;
  /**
   * Names a plugin's context is given that the file also declares as
   * something else (`init(ctx) { list.map(ctx => …) }`): which a call reaches
   * is not known here, so none of them is read as the context.
   */
  shadowed: ReadonlySet<string>;
  /**
   * Names the file declares more than once (`const s = ctx.services` beside
   * `list.map(s => …)`): which declaration a use reaches is not read here,
   * so none of them is proven a plugin's own context, container or service.
   */
  reused: ReadonlySet<string>;
}

/** Whether `node` is `new Nextly(…)`: an instance whose default its own options set. */
function isNewNextly(node: unknown, constructors: Constructors): boolean {
  const value = unwrapped(node);
  if (!isNode(value) || value.type !== "NewExpression") return false;
  const callee = unwrapped(value.callee);
  if (!isNode(callee)) return false;
  if (callee.type === "Identifier") {
    return constructors.names.has(callee.name as string);
  }
  // `new N.Nextly(…)`, where `import * as N from "nextly"`.
  const module = unwrapped(callee.object);
  return (
    memberName(callee) === "Nextly" &&
    isNode(module) &&
    module.type === "Identifier" &&
    constructors.modules.has(module.name as string)
  );
}

/**
 * The names the Nextly class is reached by in a file: the name it imports it
 * under from `nextly` (`import { Nextly }`, `import { Nextly as CMS }`), and
 * the names of `nextly` imported whole (`import * as N`), whose `.Nextly` it
 * is. A `Nextly` the file declares itself, or uses without importing it, is
 * not the Direct API's.
 */
interface Constructors {
  names: ReadonlySet<string>;
  modules: ReadonlySet<string>;
  /**
   * Those of `names` and `modules` the file also declares as something else
   * (a parameter, a variable, a function, a class): read for the whole file,
   * not scope by scope, so which one a `new` reaches is not known here.
   */
  shadowed: ReadonlySet<string>;
}

/** The {@link Constructors} of the file `root`, read from its imports. */
function constructorsOf(root: SyntaxNode): Constructors {
  const names = new Set<string>();
  const modules = new Set<string>();
  walk(root, node => {
    const imports = importedNames(node);
    if (!imports?.fromNextly) return;
    for (const { local, specifier } of imports.names) {
      if (specifier.type === "ImportNamespaceSpecifier") {
        modules.add(local);
      } else if (importedName(specifier) === "Nextly") {
        names.add(local);
      }
    }
  });
  const declared = localDeclarations(root);
  const shadowed = new Set(
    [...names, ...modules].filter(name => declared.has(name))
  );
  return { names, modules, shadowed };
}

/** Every name the file `root` declares itself, other than by an import. */
function localDeclarations(root: SyntaxNode): Set<string> {
  const declared = new Set<string>();
  walk(root, node => {
    for (const name of declaredNames(node)) declared.add(name);
    if (node.type !== "VariableDeclarator") return;
    for (const name of bindingNames(node.id)) declared.add(name);
  });
  return declared;
}

/**
 * The name `new …` reaches the Nextly class by, where the file also declares
 * that name as something else: `CMS` of `function make(CMS) { new CMS() }`.
 */
function shadowedConstructor(
  node: SyntaxNode,
  constructors: Constructors
): string | undefined {
  const callee = unwrapped(node.callee);
  const name = isNode(callee)
    ? callee.type === "Identifier"
      ? (callee.name as string)
      : nameOf(unwrapped(callee.object))
    : undefined;
  return name !== undefined && constructors.shadowed.has(name)
    ? name
    : undefined;
}

/**
 * How a file reaches the getters, by its imports only: `names`, each local
 * name a getter is imported under, with the getter it is (`requireNextly as
 * getCms` from `nextly/runtime`, or the `getNextlyInstance` helper `nextly
 * init` writes, from whichever module of the site's holds it); `modules`, the
 * names of Nextly's modules imported whole, whose getters a call names as
 * members. A getter the file declares itself, a name it also declares as
 * something else, and another module's function of a getter's name are not
 * among them: a call on what one returns is listed, not rewritten.
 */
interface Getters {
  names: ReadonlyMap<string, string>;
  modules: ReadonlySet<string>;
}

/** The helper `nextly init` writes into a site, which hands out the shared instance. */
const SITE_GETTER = "getNextlyInstance";

/** The {@link Getters} of the file `root`, read from its imports. */
function gettersOf(root: SyntaxNode): Getters {
  const names = new Map<string, string>();
  const modules = new Set<string>();
  walk(root, node => {
    const imports = importedNames(node);
    if (!imports || node.importKind === "type") return;
    for (const { local, specifier } of imports.names) {
      if (specifier.type === "ImportNamespaceSpecifier") {
        if (GETTER_MODULES.has(imports.module)) modules.add(local);
        continue;
      }
      const getter = getterImported(imports.module, specifier);
      if (getter !== undefined) names.set(local, getter);
    }
  });
  const declared = localDeclarations(root);
  for (const name of [...names.keys(), ...modules]) {
    if (declared.has(name)) {
      names.delete(name);
      modules.delete(name);
    }
  }
  return { names, modules };
}

/** The getter an import specifier brings in from `module`, if it brings in one. */
function getterImported(
  module: string,
  specifier: SyntaxNode
): string | undefined {
  if (specifier.importKind === "type") return undefined;
  const imported = importedName(specifier);
  // The helper `nextly init` writes lives in the site's own code; a package's
  // function of that name is another library's.
  if (imported === SITE_GETTER) {
    return siteModule(module) ? SITE_GETTER : undefined;
  }
  return GETTER_MODULES.has(module) &&
    imported !== undefined &&
    NEXTLY_GETTERS.has(imported)
    ? imported
    : undefined;
}

/**
 * Whether `module` is one of the site's own, not a package: a relative or
 * absolute path, or a path alias (`@/lib/nextly`, `~/lib`, `#lib`). A
 * package name never starts so: a scoped one is `@scope/name`.
 */
function siteModule(module: string): boolean {
  return /^(\.|\/|@\/|~\/|#)/.test(module);
}

/** The name an import specifier brings in (`requireNextly` of `requireNextly as getCms`). */
function importedName(specifier: SyntaxNode): string | undefined {
  return isNode(specifier.imported)
    ? (specifier.imported.name as string | undefined)
    : undefined;
}

/**
 * An import declaration's module, its local names, each with its specifier,
 * and whether it imports from Nextly's own package; undefined for any other
 * node.
 */
function importedNames(node: SyntaxNode):
  | {
      module: string;
      fromNextly: boolean;
      names: { local: string; specifier: SyntaxNode }[];
    }
  | undefined {
  if (node.type !== "ImportDeclaration") return undefined;
  const module = isNode(node.source) ? String(node.source.value) : "";
  const names = ((node.specifiers as unknown[]) ?? []).flatMap(specifier =>
    isNode(specifier) && isNode(specifier.local)
      ? [{ local: specifier.local.name as string, specifier }]
      : []
  );
  return { module, fromNextly: module === NEXTLY_PACKAGE, names };
}

/** The service `init` reads, where it is `<…>.services.<service>`, or off a second name for the container. */
function serviceMember(
  init: unknown,
  containers: ReadonlySet<string>
): string | undefined {
  const value = unwrapped(init);
  if (!isNode(value)) return undefined;
  const service = memberName(value);
  return isContainer(value.object, containers) ? service : undefined;
}

/**
 * Whether `node` is a plugin's services container: `ctx.services`, any
 * `.services`, or a second name the file gave one (`Bound.containers`).
 */
function isContainer(node: unknown, containers: ReadonlySet<string>): boolean {
  const value = unwrapped(node);
  if (nameOf(value) === "services") return true;
  return (
    isNode(value) &&
    value.type === "Identifier" &&
    containers.has(value.name as string)
  );
}

/** The names a pattern gives the services container: `{ services: s }`. */
function containerNames(id: SyntaxNode): string[] {
  if (id.type !== "ObjectPattern") return [];
  return ((id.properties as unknown[]) ?? []).flatMap(property => {
    const named = renamedProperty(property);
    return named?.key === "services" ? [named.value] : [];
  });
}

/** `{ key: value }` of a destructured property naming both as plain names. */
function renamedProperty(
  property: unknown
): { key: string; value: string } | undefined {
  if (!isNode(property) || property.type !== "ObjectProperty") return undefined;
  const { key, value } = property;
  if (!isNode(key) || key.type !== "Identifier") return undefined;
  if (!isNode(value) || value.type !== "Identifier") return undefined;
  return { key: key.name as string, value: value.name as string };
}

/**
 * The names `pattern = init` binds to a plugin service, where `init` is the
 * services container, those it binds with a default (`Bound.defaulted`), and
 * those it gives the container itself (`const { services: s } = ctx`).
 */
function serviceBindings(id: SyntaxNode, init: unknown, bound: Bound): void {
  if (id.type === "Identifier") {
    bindServiceMember(id.name as string, init, bound);
    return;
  }
  // `const { services: s } = ctx`: a second name for the container.
  const proven = isContext(init, bound);
  for (const name of containerNames(id)) {
    bound.containers.add(name);
    if (proven && !bound.reused.has(name)) bound.provenContainers.add(name);
  }
  bindServicePattern(id, init, bound);
}

/** `const collections = ctx.services.collections`: one service, by name. */
function bindServiceMember(name: string, init: unknown, bound: Bound): void {
  const service = serviceMember(init, bound.containers);
  if (service === undefined) return;
  bound.services.set(name, service);
  const container = (unwrapped(init) as SyntaxNode).object;
  if (containerProven(container, bound) && !bound.reused.has(name)) {
    bound.provenServices.add(name);
  }
}

/** `const { collections, media: files } = ctx.services`: services, by the names given them. */
function bindServicePattern(id: SyntaxNode, init: unknown, bound: Bound): void {
  if (id.type !== "ObjectPattern" || !isContainer(init, bound.containers))
    return;
  const proven = containerProven(init, bound);
  for (const property of (id.properties as unknown[]) ?? []) {
    const named = renamedProperty(property);
    if (named) bound.services.set(named.value, named.key);
    if (named && proven && !bound.reused.has(named.value)) {
      bound.provenServices.add(named.value);
    }
    for (const name of defaultedNames(property)) bound.defaulted.add(name);
  }
}

/** Whether `node` is a name known to hold a plugin's own context (`Bound.contexts`). */
function isContext(node: unknown, bound: Bound): boolean {
  const value = unwrapped(node);
  return (
    isNode(value) &&
    value.type === "Identifier" &&
    bound.contexts.has(value.name as string)
  );
}

/**
 * Whether `node` is the services container of a plugin's own context:
 * `ctx.services` off a context, or a second name given one.
 */
function containerProven(node: unknown, bound: Bound): boolean {
  const value = unwrapped(node);
  if (!isNode(value)) return false;
  if (value.type === "Identifier") {
    return bound.provenContainers.has(value.name as string);
  }
  return memberName(value) === "services" && isContext(value.object, bound);
}

/**
 * Whether a service call's owner is reached off a plugin's own context: a
 * service name taken off one, or `<container>.<service>` of one.
 */
function ownerProven(owner: unknown, bound: Bound): boolean {
  const value = unwrapped(owner);
  if (!isNode(value)) return false;
  if (value.type === "Identifier") {
    return bound.provenServices.has(value.name as string);
  }
  return containerProven(value.object, bound);
}

/**
 * The names a destructured property binds with a default:
 * `{ media = fallback }`, `{ media: files = fallback }`.
 */
function defaultedNames(property: unknown): string[] {
  const value = isNode(property) ? property.value : undefined;
  return isNode(value) && value.type === "AssignmentPattern"
    ? bindingNames(value)
    : [];
}

/** The package whose `nextly` export is the Direct API. */
const NEXTLY_PACKAGE = "nextly";

/**
 * Whether the file `root` imports from one of Nextly's packages: `nextly`,
 * a subpath of it, or an `@nextlyhq` package, a type import included.
 */
function importsFromNextlyIn(root: SyntaxNode): boolean {
  let found = false;
  walk(root, node => {
    const module = importedNames(node)?.module;
    if (module !== undefined && isNextlyModule(module)) found = true;
  });
  return found;
}

/** Whether `module` is one of Nextly's: `nextly`, a subpath of it, or an `@nextlyhq` package. */
function isNextlyModule(module: string): boolean {
  return (
    module === NEXTLY_PACKAGE ||
    module.startsWith(`${NEXTLY_PACKAGE}/`) ||
    module.startsWith("@nextlyhq/")
  );
}

/** The modules of Nextly's own package that export a getter. */
const GETTER_MODULES: ReadonlySet<string> = new Set([
  NEXTLY_PACKAGE,
  `${NEXTLY_PACKAGE}/runtime`,
]);

/**
 * The names a parameter, a catch clause, a function or a class declares in
 * `node`: names that may be something other than the Direct API.
 */
function declaredNames(node: SyntaxNode): string[] {
  return scopeIdentifiers(node).map(id => id.name as string);
}

/** The identifiers `declaredNames` names. */
function scopeIdentifiers(node: SyntaxNode): SyntaxNode[] {
  const own =
    node.type === "FunctionDeclaration" || node.type === "ClassDeclaration"
      ? bindingIdentifiers(node.id)
      : [];
  const params = Array.isArray(node.params)
    ? node.params.flatMap(param => bindingIdentifiers(param))
    : [];
  const caught =
    node.type === "CatchClause" ? bindingIdentifiers(node.param) : [];
  return [...own, ...params, ...caught];
}

/**
 * Every name a binding declares, whatever its pattern: `a`, `a = b`,
 * `...a`, `[a, b]`, `{ a, b: { c } }`, and a constructor's `private a`.
 */
function bindingNames(pattern: unknown): string[] {
  return bindingIdentifiers(pattern).map(id => id.name as string);
}

/** The identifiers a binding declares, as `bindingNames` names them. */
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

/**
 * `name = value` or `const name = value`: bound to the Direct API where the
 * value is one, else a declaration of something else (`elsewhere`).
 */
function readAssignment(
  node: SyntaxNode,
  bound: Bound,
  constructed: Set<string>,
  elsewhere: Set<string>
): void {
  const declarator = node.type === "VariableDeclarator";
  if (!declarator && node.type !== "AssignmentExpression") return;
  const target = declarator ? node.id : node.left;
  if (!isNode(target) || target.type !== "Identifier") return;
  const name = target.name as string;
  const value = declarator ? node.init : node.right;
  const plain = unwrapped(value);
  if (bindName(name, value, bound, constructed)) return;
  if (bindsServices(name, plain, bound)) return;
  elsewhere.add(name);
  if (bindHeld(name, plain, bound)) return;
  // `const api = await getCms()`: what a function of the file's own returns.
  const source = heldSource(plain, bound);
  if (source !== undefined) bound.unknown.set(name, source);
}

/**
 * Whether `name = value` names the services container or a service in it:
 * `const s = ctx.services` (or a second name for one) is recorded as the
 * container (`Bound.containers`); `const direct = ctx.services.collections`
 * is a plugin service, which `serviceBindings` records.
 */
function bindsServices(name: string, value: unknown, bound: Bound): boolean {
  // `saved = captured`: a second name for a plugin's own context.
  if (isContext(value, bound)) {
    if (!bound.reused.has(name)) bound.contexts.add(name);
    return true;
  }
  if (isContainer(value, bound.containers)) {
    bound.containers.add(name);
    if (containerProven(value, bound) && !bound.reused.has(name)) {
      bound.provenContainers.add(name);
    }
    return true;
  }
  // `const files = media`: a second name for a service, as sure as the first.
  const service =
    isNode(value) && value.type === "Identifier"
      ? (value.name as string)
      : undefined;
  if (service !== undefined && bound.services.has(service)) {
    bound.services.set(name, bound.services.get(service)!);
    if (bound.provenServices.has(service) && !bound.reused.has(name)) {
      bound.provenServices.add(name);
    }
    return true;
  }
  return isNode(value) && isContainer(value.object, bound.containers);
}

/**
 * Binds `name` where `value` is an instance not known to be the shared one,
 * or part of one: a `nextly` passed in (`deps.nextly`), a namespace taken off
 * the instance (`nextly.media`), or one taken off a `nextly` passed in
 * (`deps.nextly.media`). Whether it bound `name`.
 */
function bindHeld(name: string, value: unknown, bound: Bound): boolean {
  if (passedNextly(value, bound)) {
    bound.passed.add(name);
    return true;
  }
  const namespace = memberName(value);
  if (namespace === undefined || !DIRECT_NAMESPACES.has(namespace)) {
    return false;
  }
  const owner = (value as SyntaxNode).object;
  if (isNextly(owner, bound)) {
    bound.namespaces.add(name);
    return true;
  }
  if (!passedNextly(unwrapped(owner), bound)) return false;
  bound.passed.add(name);
  return true;
}

/**
 * Whether `value` is a `nextly` passed in on something other than a request
 * (`deps.nextly`, `this.nextly`), or a name already holding one.
 */
function passedNextly(value: unknown, bound: Bound): boolean {
  if (!isNode(value)) return false;
  if (value.type === "Identifier")
    return bound.passed.has(value.name as string);
  return memberName(value) === "nextly" && !onRequest(value.object);
}

/**
 * The function the codemod does not know whose result `value` holds: its
 * call (`await getCms()`), or a name already holding one (`const again =
 * api`, where `api` does).
 */
function heldSource(value: unknown, bound: Bound): string | undefined {
  const held =
    isNode(value) && value.type === "Identifier"
      ? bound.unknown.get(value.name as string)
      : undefined;
  return unknownSource(value, bound.getters) ?? held;
}

/**
 * The names a destructuring pattern gives a `nextly`: `shared`, a request's
 * own (`const { nextly: api } = req`, a hook's `({ req: { nextly } })`), which
 * is the shared instance; `held`, one off anything else, or a request's
 * given a default, which may be another instance or the default itself;
 * `namespaces`, those taken off a request's (`{ req: { nextly: { users } } }`).
 * `fromRequest` says the pattern takes a request apart; a nested `req` or
 * `request` property's pattern does too.
 */
function nextlyHandles(pattern: unknown, fromRequest: boolean): Handles {
  const found = emptyHandles();
  const object =
    isNode(pattern) && pattern.type === "AssignmentPattern"
      ? pattern.left
      : pattern;
  if (!isNode(object) || object.type !== "ObjectPattern") return found;
  for (const property of (object.properties as unknown[]) ?? []) {
    if (isNode(property) && property.type === "ObjectProperty") {
      addHandles(found, propertyHandles(property, fromRequest));
    }
  }
  return found;
}

/**
 * One destructured property's `nextly` handles: its own value where it is
 * `nextly`, else those of the pattern it holds, which takes a request apart
 * where the property is `req` or `request`.
 */
function propertyHandles(property: SyntaxNode, fromRequest: boolean): Handles {
  const key = propertyName(property);
  const value = property.value;
  if (key !== "nextly") {
    return nextlyHandles(value, key === "req" || key === "request");
  }
  const found = emptyHandles();
  if (!isNode(value)) return found;
  if (value.type === "Identifier") {
    (fromRequest ? found.shared : found.held).push(value.name as string);
  } else if (value.type === "ObjectPattern" && fromRequest) {
    found.namespaces.push(...bindingNames(value));
  } else {
    found.held.push(...bindingNames(value));
  }
  return found;
}

/** What `nextlyHandles` finds, by what each name holds. */
interface Handles {
  shared: string[];
  held: string[];
  namespaces: string[];
}

function emptyHandles(): Handles {
  return { shared: [], held: [], namespaces: [] };
}

function addHandles(into: Handles, from: Handles): void {
  into.shared.push(...from.shared);
  into.held.push(...from.held);
  into.namespaces.push(...from.namespaces);
}

/** The `nextly` handles a function's parameters take apart (`nextlyHandles`). */
function paramHandles(node: SyntaxNode): Handles {
  const found = emptyHandles();
  if (!FUNCTION_TYPES.has(node.type) || !Array.isArray(node.params)) {
    return found;
  }
  for (const param of node.params)
    addHandles(found, nextlyHandles(param, false));
  return found;
}

/**
 * Records what `nextlyHandles` found: a request's `nextly` as the shared
 * instance, and any other as a `nextly` passed in, whose calls are listed.
 */
function bindHandles(handles: Handles, bound: Bound): void {
  for (const name of handles.shared) bound.nextly.add(name);
  for (const name of handles.held) bound.passed.add(name);
  for (const name of handles.namespaces) bound.namespaces.add(name);
}

/**
 * `const { … } = value`: names taken out of `.services` are plugin services;
 * out of anything else, something else (`elsewhere`), and those taken off the
 * Direct API are its namespaces.
 */
function readDestructure(
  node: SyntaxNode,
  bound: Bound,
  elsewhere: Set<string>
): void {
  if (node.type !== "VariableDeclarator" || !isNode(node.id)) return;
  serviceBindings(node.id, node.init, bound);
  if (isContainer(node.init, bound.containers)) return;
  // `const { nextly: api } = req`: a request's `nextly`, under a name of its
  // own, is the shared instance, as `req.nextly` is.
  const handles = nextlyHandles(node.id, onRequest(node.init));
  bindHandles(handles, bound);
  // `const [a, b] = …` and `const { a } = …`; a plain name is read by
  // `readAssignment`.
  const names = node.id.type === "Identifier" ? [] : bindingNames(node.id);
  for (const name of names) {
    if (!handles.shared.includes(name)) elsewhere.add(name);
  }
  // `const { users } = deps.nextly`: namespaces of a `nextly` passed in.
  if (passedNextly(unwrapped(node.init), bound)) {
    for (const name of names) bound.passed.add(name);
    return;
  }
  if (!isNextly(node.init, bound)) return;
  for (const name of names) bound.namespaces.add(name);
}

/**
 * An import's names: `import { nextly as cms } from "nextly"` binds the Direct
 * API, from Nextly's own package only; any other name it brings in, another
 * package's `nextly` among them, is something else (`elsewhere`).
 */
function readImport(
  node: SyntaxNode,
  bound: Bound,
  elsewhere: Set<string>
): void {
  const imports = importedNames(node);
  if (!imports) return;
  for (const { local, specifier } of imports.names) {
    if (imports.fromNextly && importsNextly(specifier)) {
      bound.nextly.add(local);
      continue;
    }
    elsewhere.add(local);
    if (local === "nextly") bound.nextly.delete(local);
    // A value of the site's own module, which a call may reach the shared
    // instance through; a type brings in no value to call.
    const typeOnly =
      node.importKind === "type" || specifier.importKind === "type";
    if (!typeOnly && !isNextlyModule(imports.module)) {
      bound.imported.set(local, imports.module);
    }
  }
}

/**
 * The names a file binds to the Direct API or to a plugin service. Read for
 * the whole file, not per scope: a name bound to one anywhere is read as one
 * everywhere in it, unless the file also declares it as something else, when
 * it is ambiguous and its calls are listed (`Bound.ambiguous`).
 */
function boundNames(root: SyntaxNode): Bound {
  const bound: Bound = {
    nextly: new Set(["nextly"]),
    typed: new Set(),
    configured: new Set(),
    passed: new Set(),
    services: new Map(),
    defaulted: new Set(),
    containers: new Set(),
    contexts: new Set(),
    provenContainers: new Set(),
    provenServices: new Set(),
    ambiguous: new Set(),
    unknown: new Map(),
    namespaces: new Set(),
    constructors: constructorsOf(root),
    getters: gettersOf(root),
    importsFromNextly: importsFromNextlyIn(root),
    imported: new Map(),
    shadowed: new Set(),
    reused: new Set(),
  };
  bound.shadowed = shadowedContexts(root, bound.importsFromNextly);
  bound.reused = reusedNames(root);
  // A name ever given an instance of its own (`api = new Nextly(…)`): that
  // instance's options set its default, so its calls are not read as relying
  // on the shared one's; the construction itself is rewritten instead.
  const constructed = new Set<string>();
  // Read again until nothing new is bound: a function's body is read before
  // a declaration further down (`const s = ctx.services`) that tells what a
  // name in it holds. Each pass reads every name declared as something else
  // afresh, so a name bound in a later pass is not taken for one. A file's
  // bindings settle in as many passes as its longest chain of names; the cap
  // only keeps a pathological file from holding the run.
  let declaredElsewhere = readBindings(root, bound, constructed);
  let size = boundSize(bound);
  for (let pass = 0; pass < MAX_BINDING_PASSES; pass++) {
    declaredElsewhere = readBindings(root, bound, constructed);
    const grown = boundSize(bound);
    if (grown === size) break;
    size = grown;
  }
  for (const name of constructed) bound.nextly.delete(name);
  for (const name of bound.configured) bound.nextly.delete(name);
  // A name given the Direct API or a plugin service that the file also
  // declares as something else: which a call reaches is not known here.
  // `nextly` itself keeps its meaning, as the package's own name for it.
  for (const name of bound.nextly) {
    if (name !== "nextly" && declaredElsewhere.has(name)) {
      bound.nextly.delete(name);
      bound.ambiguous.add(name);
    }
  }
  // `nextly` itself, where the file declares or imports it as something else:
  // a parameter, or a site's own module's export.
  if (declaredElsewhere.has("nextly")) {
    bound.nextly.delete("nextly");
    bound.ambiguous.add("nextly");
  }
  for (const name of [...bound.services.keys()]) {
    if (declaredElsewhere.has(name)) {
      bound.services.delete(name);
      bound.ambiguous.add(name);
    }
  }
  for (const name of bound.nextly) bound.typed.delete(name);
  return bound;
}

/** Whether an import specifier brings in the package's `nextly` under some name. */
function importsNextly(node: SyntaxNode): boolean {
  const imported = node.imported;
  return (
    isNode(imported) &&
    imported.type === "Identifier" &&
    imported.name === "nextly" &&
    isNode(node.local)
  );
}

/**
 * What `name = value` binds `name` to: an instance of its own, the shared
 * Direct API (from a getter, a request's `.nextly`, or another name bound to
 * it), or `requireNextly(config)`'s instance.
 */
function bindName(
  name: string,
  value: unknown,
  bound: Bound,
  constructed: Set<string>
): boolean {
  if (isNewNextly(value, bound.constructors)) {
    constructed.add(name);
    return true;
  }
  if (getterCall(value, bound.getters) === "configured") {
    bound.configured.add(name);
    return true;
  }
  // The shared Direct API as `isNextly` reads it: a getter's call, a name
  // bound to it, or a request's `nextly`. Another object's `nextly` is passed
  // in (`passedNextly`).
  if (isNextly(value, bound)) {
    bound.nextly.add(name);
    return true;
  }
  // `let api;` binds nothing yet: a later assignment says what it holds.
  return value === null || value === undefined;
}

/** The most passes over a file's bindings before the codemod stops reading them. */
const MAX_BINDING_PASSES = 10;

/**
 * One pass over the file's bindings, adding to `bound` and `constructed`.
 * Returns the names the pass found declared as something else.
 */
function readBindings(
  root: SyntaxNode,
  bound: Bound,
  constructed: Set<string>
): Set<string> {
  const declaredElsewhere = new Set<string>();
  walk(root, node => {
    readAssignment(node, bound, constructed, declaredElsewhere);
    // A hook's `({ req: { nextly } })`: the request's `nextly` is the shared
    // instance; every other name a parameter declares is something else.
    const handles = paramHandles(node);
    bindHandles(handles, bound);
    for (const name of declaredNames(node)) {
      if (!handles.shared.includes(name)) declaredElsewhere.add(name);
    }
    readImport(node, bound, declaredElsewhere);
    readContexts(node, bound);
    // A parameter, or any other name, declared `Nextly`.
    if (node.type === "Identifier" && typedNextly(node)) {
      bound.typed.add(node.name as string);
      return;
    }
    readDestructure(node, bound, declaredElsewhere);
  });
  return declaredElsewhere;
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
 * The names `node` gives a plugin's own context: one typed `PluginContext`,
 * or every parameter of a function inside a `definePlugin(…)` call, in a
 * file that imports from Nextly, where each hook is handed the context.
 */
function readContexts(node: SyntaxNode, bound: Bound): void {
  for (const id of contextIdentifiers(node, bound.importsFromNextly)) {
    const name = id.name as string;
    if (!bound.shadowed.has(name)) bound.contexts.add(name);
  }
}

/**
 * The identifiers `node` gives a plugin's context: itself, where it is typed
 * `PluginContext`, or the parameters of the hooks a `definePlugin(…)` call
 * holds, in a file that imports from Nextly.
 */
function contextIdentifiers(
  node: SyntaxNode,
  importsFromNextly: boolean
): SyntaxNode[] {
  if (node.type === "Identifier" && typeNameOf(node) === "PluginContext") {
    return [node];
  }
  if (!importsFromNextly || node.type !== "CallExpression") return [];
  if (calleeName(node) !== "definePlugin") return [];
  return ((node.arguments as unknown[]) ?? [])
    .flatMap(definitionHooks)
    .flatMap(hook =>
      ((hook.params as unknown[]) ?? []).flatMap(bindingIdentifiers)
    );
}

/**
 * The names a plugin's context is given that the file also gives another
 * value (`Bound.shadowed`): a declaration of something else, or an
 * assignment (`ctx = client`).
 */
function shadowedContexts(
  root: SyntaxNode,
  importsFromNextly: boolean
): Set<string> {
  const contexts = new Set<SyntaxNode>();
  const declared = new Map<string, Set<SyntaxNode>>();
  const declare = (id: SyntaxNode) => {
    const name = id.name as string;
    declared.set(name, (declared.get(name) ?? new Set()).add(id));
  };
  walk(root, node => {
    for (const id of contextIdentifiers(node, importsFromNextly)) {
      contexts.add(id);
      declare(id);
    }
    for (const id of givenIdentifiers(node)) declare(id);
  });
  const shadowed = new Set<string>();
  for (const id of contexts) {
    const name = id.name as string;
    const all = declared.get(name) ?? new Set();
    if ([...all].some(other => !contexts.has(other))) shadowed.add(name);
  }
  return shadowed;
}

/** The names `root` declares more than once, by any declaration (`Bound.reused`). */
function reusedNames(root: SyntaxNode): Set<string> {
  const seen = new Set<string>();
  const reused = new Set<string>();
  walk(root, node => {
    for (const id of givenIdentifiers(node)) {
      const name = id.name as string;
      if (seen.has(name)) reused.add(name);
      seen.add(name);
    }
  });
  return reused;
}

/**
 * The identifiers `node` gives a value: what it declares, and what an
 * assignment sets (`s = client.services`). A `let` with no value gives none,
 * so `let saved; saved = ctx` gives `saved` one value, not two.
 */
function givenIdentifiers(node: SyntaxNode): SyntaxNode[] {
  if (node.type === "VariableDeclarator" && node.init == null) return [];
  if (node.type === "AssignmentExpression") {
    return bindingIdentifiers(node.left);
  }
  return declaredIdentifiers(node);
}

/** The identifiers `node` declares: a function's, class's or catch's names and parameters, a variable's. */
function declaredIdentifiers(node: SyntaxNode): SyntaxNode[] {
  const variable =
    node.type === "VariableDeclarator" ? bindingIdentifiers(node.id) : [];
  return [...scopeIdentifiers(node), ...variable];
}

/**
 * The functions a plugin's definition holds, in its objects and lists: the
 * hooks Nextly calls with the context. A function inside one of them is not
 * one: what its own caller hands it may be anything (`clients.map(client =>
 * …)`), so its parameters are never read as the context.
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
 * How many bindings `bound` holds: a pass that adds none has read everything
 * the file declares. Passes only add, so the count grows until it stops.
 */
function boundSize(bound: Bound): number {
  return [
    bound.nextly,
    bound.typed,
    bound.configured,
    bound.passed,
    bound.services,
    bound.defaulted,
    bound.containers,
    bound.contexts,
    bound.provenContainers,
    bound.provenServices,
    bound.unknown,
    bound.namespaces,
    bound.imported,
  ].reduce((total, held) => total + held.size, 0);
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

/**
 * The property names an object literal writes itself, and whether it spreads
 * anything in. A key it cannot read (`[key]: value`) may be any option, so it
 * counts as a spread: what it sets is not known.
 */
function keysOf(object: SyntaxNode): {
  keys: Set<string>;
  spreads: boolean;
  values: Map<string, unknown>;
} {
  const keys = new Set<string>();
  const values = new Map<string, unknown>();
  let spreads = false;
  for (const property of (object.properties as unknown[]) ?? []) {
    if (!isNode(property)) continue;
    if (property.type === "SpreadElement") {
      spreads = true;
      continue;
    }
    const name = propertyName(property);
    if (name !== undefined) {
      keys.add(name);
      values.set(name, property.value);
    } else {
      spreads = true;
    }
  }
  return { keys, spreads, values };
}

/**
 * A property's written name: `{ key: … }`, `{ "key": … }`, or a computed key
 * that is a literal (`{ ["key"]: … }`, ``{ [`key`]: … }``); none for any other
 * computed key, whose name is known only at run time.
 */
function propertyName(property: SyntaxNode): string | undefined {
  const key = property.key;
  if (!isNode(key)) return undefined;
  if (property.computed !== true && key.type === "Identifier") {
    return key.name as string;
  }
  if (key.type === "StringLiteral") return key.value as string;
  if (property.computed === true && key.type === "TemplateLiteral") {
    const quasis = (key.quasis as SyntaxNode[] | undefined) ?? [];
    const expressions = (key.expressions as unknown[] | undefined) ?? [];
    if (expressions.length === 0 && quasis.length === 1) {
      const cooked = (quasis[0]?.value as { cooked?: unknown } | undefined)
        ?.cooked;
      return typeof cooked === "string" ? cooked : undefined;
    }
  }
  return undefined;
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
 * What an options object says about who the call is made as: `stated` by a
 * key whose value cannot be undefined, `unsure` where such a key's value may
 * be (its name), or `absent`.
 */
function accessSaid(
  object: SyntaxNode,
  rules: AccessKeys
): { said: "stated" } | { said: "unsure"; key: string } | { said: "absent" } {
  const { values } = keysOf(object);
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

/** What the codemod does with one call's options. */
type Decision =
  | { kind: "edit"; edits: Edit[] }
  | { kind: "leave" }
  | { kind: "list"; reason: string };

/** A Direct API call: trust put first, so whatever the call says still wins. */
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
  const options = args[0];
  if (options.type === "SpreadElement") {
    return { kind: "list", reason: "its arguments are spread in" };
  }
  const object = objectLiteral(options);
  if (object) {
    // Already says, or is made as a plugin's person, which is never trusted.
    const access = accessSaid(object, DIRECT_ACCESS);
    if (access.said === "stated") return { kind: "leave" };
    if (access.said === "unsure") return unsureListing(access.key);
    // A spread may set `overrideAccess` to undefined, which would overwrite
    // trust put before it, and trust put after it would overwrite a `false`.
    if (keysOf(object).spreads) return SPREAD_LISTING;
    return {
      kind: "edit",
      edits: [firstEntry(source, object, "overrideAccess: true")],
    };
  }
  // Held in a name or built by an expression: it may set `overrideAccess`
  // to undefined, or name a person, whom trust would refuse.
  return SPREAD_LISTING;
}

/** The listing for a call on a name the file also declares as something else. */
function ambiguousListing(name: string): Decision {
  return {
    kind: "list",
    reason: `the name \`${name}\` also names something else in this file: if this one is the shared instance or a plugin service, add \`overrideAccess: true\` or \`as: "system"\``,
  };
}

/**
 * The listing for a service method called on a name the codemod cannot tie to
 * one plugin service: one bound with a default, which may hold the default,
 * or one the file also gives something else.
 */
function serviceOwnerListing(
  owner: unknown,
  method: string,
  bound: Bound
): Decision | undefined {
  if (!isNode(owner) || owner.type !== "Identifier") return undefined;
  const name = owner.name as string;
  if (bound.defaulted.has(name)) {
    return {
      kind: "list",
      reason: `the name \`${name}\` is bound with a default, which it may hold: if it is the plugin's service, give it \`as: "system"\``,
    };
  }
  const serviceMethod = Object.values(SERVICE_OPTIONS_AT).some(table =>
    Object.hasOwn(table, method)
  );
  return bound.ambiguous.has(name) && serviceMethod
    ? ambiguousListing(name)
    : undefined;
}

/** The listing for options that may set `overrideAccess` to undefined. */
const SPREAD_LISTING: Decision = {
  kind: "list",
  reason:
    "its options are held in or spread in a value, which may set `overrideAccess` to undefined or name a person: where it must skip the rules, give it `overrideAccess: true`",
};

/** A plugin service call: `as: "system"` where it named no caller and no `as`. */
function serviceDecision(
  source: string,
  call: SyntaxNode,
  at: number,
  // Whether the method ignored the caller its options named, and so ran as
  // the system whoever they named: `users` and the media reads.
  ignoredItsCaller = false
): Decision {
  const args = (call.arguments as SyntaxNode[]) ?? [];
  if (args.some(arg => arg.type === "SpreadElement")) {
    return { kind: "list", reason: "its arguments are spread in" };
  }
  if (args.length <= at) {
    // The options are left off: added in their place, with `undefined` for
    // any argument between that was left off too.
    const last = args[args.length - 1];
    const fill = Array.from({ length: at - args.length }, () => "undefined");
    const text = [...fill, '{ as: "system" }']
      .map(part => `, ${part}`)
      .join("");
    if (!last)
      return { kind: "list", reason: "it passes none of its arguments" };
    const end = last.end as number;
    return { kind: "edit", edits: [{ start: end, end, text }] };
  }
  const options = args[at];
  if (options.type === "Identifier" && options.name === "undefined") {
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
  if (!object) {
    return {
      kind: "list",
      reason: "its options are held in a variable, which may name a user",
    };
  }
  const { keys, spreads } = keysOf(object);
  const access = accessSaid(object, SERVICE_ACCESS);
  if (access.said === "stated") return { kind: "leave" };
  if (access.said === "unsure") return unsureListing(access.key);
  if (keys.has("user")) {
    // `users` and the media reads ignored the caller they were handed, so
    // ran as the system whoever it named; they are now checked as that user.
    if (ignoredItsCaller) {
      return {
        kind: "list",
        reason:
          'it names a `user` and no `as`: it ran as the system whoever it named, and is now checked as that user; where the plugin acts for itself, add `as: "system"`',
      };
    }
    // Checked as the user when one is there, as before; but a user that is
    // absent at run time ran as the system, and is now a visitor.
    return {
      kind: "list",
      reason:
        'it names a `user` and no `as`: if the user can be absent, add `as: "user"` or `as: "system"`',
    };
  }
  if (spreads) {
    return {
      kind: "list",
      reason: "its options spread in a value, which may name a user",
    };
  }
  return { kind: "edit", edits: [firstEntry(source, object, 'as: "system"')] };
}

/**
 * The collection service's methods no other API is likely to share, by which
 * it is known when handed on without `.services` in front of it. `count`,
 * `createMany` and `updateMany` could be anything's, and are read only
 * through `.services`.
 */
const COLLECTION_OWN_METHODS: ReadonlySet<string> = new Set(
  Object.keys(SERVICE_OPTIONS_AT.collections).filter(
    name => !["count", "createMany", "updateMany"].includes(name)
  )
);

/** The name an expression is known by: a variable's, or a member's. */
function nameOf(node: unknown): string | undefined {
  if (isNode(node) && node.type === "Identifier") return node.name as string;
  return memberName(node);
}

/**
 * What a plugin service call `owner.method(…)` is: a service reached through
 * `.services`, or a name the file bound to one (any method of its table),
 * with where it takes its options; a call to list instead, for a service the
 * codemod cannot place options in, or the collection service's own method on
 * an object that may be something else; or undefined, not a service call.
 */
function serviceReached(
  owner: unknown,
  method: string,
  { services, containers }: Pick<Bound, "services" | "containers">
): { at: number; service: string } | { list: string; at?: number } | undefined {
  const isIdentifier = isNode(owner) && owner.type === "Identifier";
  const local = isIdentifier ? services.get(owner.name as string) : undefined;
  const parent =
    isNode(owner) && !isIdentifier ? unwrapped(owner.object) : undefined;
  const service =
    local ?? (isContainer(parent, containers) ? memberName(owner) : undefined);
  if (service === "versions") {
    return {
      list: 'a versions call with no `as` is checked now; where the plugin acts for itself, add `as: "system"` to its options',
    };
  }
  if (service !== undefined && Object.hasOwn(SERVICE_OPTIONS_AT, service)) {
    const positions = SERVICE_OPTIONS_AT[service];
    return Object.hasOwn(positions, method)
      ? { at: positions[method], service }
      : undefined;
  }
  // `deps.collections.updateEntry(…)`: likely the collection service handed
  // on, but an object of another API may share the name, so it is listed.
  return nameOf(owner) === "collections" && COLLECTION_OWN_METHODS.has(method)
    ? {
        list: 'it looks like the collection service handed on; if it is, add `as: "system"` where the plugin acts for itself',
        at: COLLECTION_OPTIONS_AT[method as keyof typeof COLLECTION_OPTIONS_AT],
      }
    : undefined;
}

/** Whether a Direct API call's options already say `overrideAccess` or name a person. */
function hasAccessOption(call: SyntaxNode): boolean {
  const object = objectLiteral(((call.arguments as SyntaxNode[]) ?? [])[0]);
  if (!object) return false;
  return accessSaid(object, DIRECT_ACCESS).said === "stated";
}

/**
 * `new Nextly(…)`: an instance whose default was trusted unless its options
 * said otherwise. Trust is put first in its options, as on a call; options
 * that already set `overrideAccess` are left, and so is anything that cannot
 * be read as an options object.
 */
function constructionDecision(
  source: string,
  node: SyntaxNode,
  constructors: Constructors
): Decision {
  const shadowed = shadowedConstructor(node, constructors);
  if (shadowed !== undefined) {
    return {
      kind: "list",
      reason: `the name \`${shadowed}\` also names something else in this file: if this one is Nextly's, give it \`overrideAccess: true\``,
    };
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
  // `new Nextly(config)`: what the options say is not known here.
  if (!object) {
    return {
      kind: "list",
      reason:
        "its options are held in a variable: if they do not say `overrideAccess`, its calls are now checked",
    };
  }
  const access = accessSaid(object, CONSTRUCTION_ACCESS);
  if (access.said === "stated") return { kind: "leave" };
  if (access.said === "unsure") return unsureListing(access.key);
  // A spread may set `overrideAccess` to undefined, which would overwrite
  // trust put before it, as a Direct API call's may.
  if (keysOf(object).spreads) return SPREAD_LISTING;
  return {
    kind: "edit",
    edits: [firstEntry(source, object, "overrideAccess: true")],
  };
}

/** The member `call` calls, `owner.method(...)`, or undefined for any other call. */
function calledMember(
  call: SyntaxNode
):
  | { owner: unknown; method: string | undefined; computed: boolean }
  | undefined {
  const callee = unwrapped(call.callee);
  if (!isNode(callee)) return undefined;
  if (
    callee.type !== "MemberExpression" &&
    callee.type !== "OptionalMemberExpression"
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
 * The handles `owner.method` may be called on: the owner itself for a
 * top-level Direct API method, and the owner's own owner for a method of a
 * namespace the default decides (`nextly.users.find`).
 */
function directHandles(
  owner: unknown,
  method: string
): { top: unknown; ofNamespace: unknown } {
  const namespace = memberName(owner);
  const parent = isNode(owner) ? unwrapped(owner.object) : undefined;
  // `nextly.media.folders.list(...)`: a namespace inside `media`.
  const ofNamespace =
    (namespace === "folders" && memberName(parent) === "media") ||
    (namespace === "settings" && memberName(parent) === "workflows")
      ? unwrapped((parent as SyntaxNode).object)
      : namespace !== undefined && DIRECT_NAMESPACES.has(namespace)
        ? parent
        : undefined;
  return { top: DIRECT_METHODS.has(method) ? owner : undefined, ofNamespace };
}

/** Whether `handle` is a name the file declares `Nextly`. */
function isTypedHandle(handle: unknown, bound: Bound): boolean {
  return (
    isNode(handle) &&
    handle.type === "Identifier" &&
    bound.typed.has(handle.name as string)
  );
}

/** Whether `handle` is `requireNextly(config)`'s instance, or a name given it. */
function isConfiguredHandle(handle: unknown, bound: Bound): boolean {
  const value = unwrapped(handle);
  if (isNode(value) && value.type === "Identifier") {
    return bound.configured.has(value.name as string);
  }
  return getterCall(value, bound.getters) === "configured";
}

/**
 * The name of a function the codemod does not know, where `handle` is what a
 * call of it returns: `instance` for `(await instance()).findByID(...)`.
 */
function unknownSource(handle: unknown, getters: Getters): string | undefined {
  const call = callOf(handle);
  if (!call || getterCall(call, getters) !== undefined) return undefined;
  return calleeName(call);
}

/**
 * A call the codemod lists rather than rewrites, because which instance it is
 * made on, and what that instance's default is, cannot be read in this file.
 */
function handleListing(
  call: SyntaxNode,
  method: string,
  { top, ofNamespace }: { top: unknown; ofNamespace: unknown },
  bound: Bound
): Decision | undefined {
  if (hasAccessOption(call)) return undefined;
  const handles = [ofNamespace, top];
  const ambiguous = handles.find(
    handle =>
      isNode(handle) &&
      handle.type === "Identifier" &&
      bound.ambiguous.has(handle.name as string)
  );
  if (ambiguous !== undefined) {
    return ambiguousListing((ambiguous as SyntaxNode).name as string);
  }
  if (handles.some(handle => isTypedHandle(handle, bound))) {
    return {
      kind: "list",
      reason:
        "it is made on an instance passed in as `Nextly`: if that is the shared one, add `overrideAccess: true`",
    };
  }
  if (handles.some(handle => isConfiguredHandle(handle, bound))) {
    return {
      kind: "list",
      reason:
        "it is made on `requireNextly(config)`'s instance, whose default is set where it was first built: if it must skip the rules, add `overrideAccess: true`",
    };
  }
  // `deps.nextly.find(…)`: a `nextly` held on something other than a
  // request, written inline or held under a name (`const api = deps.nextly`).
  if (
    handles.some(
      handle =>
        memberName(unwrapped(handle)) === "nextly" ||
        passedNextly(unwrapped(handle), bound)
    )
  ) {
    return {
      kind: "list",
      reason:
        "it is made on a `nextly` passed in, which may be an instance of its own: if it is the shared one, add `overrideAccess: true`",
    };
  }
  // A Direct API method it can tell from another API's: one only the Direct
  // API has, or one asked of a collection or a Single by name.
  const recognisable = DISTINCT_DIRECT_METHODS.has(method) || namesTarget(call);
  const held = heldListing({ top, ofNamespace }, recognisable, bound);
  if (held) return held;
  // `(await instance()).findByID(...)`, `instance().users.find(...)`.
  const source =
    unknownSource(ofNamespace, bound.getters) ??
    (recognisable ? unknownSource(top, bound.getters) : undefined);
  if (source === undefined) return undefined;
  return {
    kind: "list",
    reason: `it is made on what \`${source}()\` returns: if that is the shared instance, add \`overrideAccess: true\``,
  };
}

/**
 * A call on a name holding what this file cannot see into: what a function of
 * its own returns (`const api = await getCms(); api.findSingle(…)`), or a
 * value imported from a module of the site's own (`import { cms } from
 * "@/lib/cms"; cms.find({ collection })`). Listed when it is a namespace's
 * method, or a method the Direct API can be told by (`recognisable`).
 */
function heldListing(
  { top, ofNamespace }: { top: unknown; ofNamespace: unknown },
  recognisable: boolean,
  bound: Bound
): Decision | undefined {
  for (const handle of [ofNamespace, top]) {
    if (!isNode(handle) || handle.type !== "Identifier") continue;
    if (handle !== ofNamespace && !recognisable) continue;
    const name = handle.name as string;
    const source = bound.unknown.get(name);
    const module = bound.imported.get(name);
    if (source === undefined && module === undefined) continue;
    return {
      kind: "list",
      reason:
        source !== undefined
          ? `it is made on what \`${source}()\` returns: if that is the shared instance, add \`overrideAccess: true\``
          : `it is made on \`${name}\`, imported from \`${module}\`: if that is the shared instance, add \`overrideAccess: true\``,
    };
  }
  return undefined;
}

/**
 * `requireNextly(defaults)` that now throws `INVALID_INPUT` before any call
 * runs: the shared instance refuses trust, a `user` and an `actor` as its
 * default. Listed where the defaults ask for any of them, or may: a value of
 * `overrideAccess` other than a literal `false`, or defaults it cannot read
 * (held in a name, built by an expression, or spreading a value in).
 */
function trustedSharedDefault(
  call: SyntaxNode,
  getters: Getters
): Decision | undefined {
  if (getterName(call, getters) !== "requireNextly") return undefined;
  const options = ((call.arguments as SyntaxNode[]) ?? [])[0];
  if (options === undefined) return undefined;
  const object = objectLiteral(options);
  const refused = object ? refusedDefault(object) : "unread";
  return refused === undefined
    ? undefined
    : { kind: "list", reason: SHARED_DEFAULT_REASONS[refused] };
}

/**
 * Which default the shared instance refuses that an options literal asks for,
 * or may (`unread`, where it spreads a value in).
 */
function refusedDefault(
  object: SyntaxNode
): keyof typeof SHARED_DEFAULT_REASONS | undefined {
  const { values, spreads } = keysOf(object);
  if (values.has("user") || values.has("actor")) return "person";
  if (values.has("overrideAccess")) {
    const value = unwrapped(values.get("overrideAccess"));
    const checked =
      isNode(value) && value.type === "BooleanLiteral" && value.value === false;
    if (!checked) return "trust";
  }
  return spreads ? "unread" : undefined;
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

/** Whether a call's options name a collection or a Single: `{ collection }`, `{ slug }`. */
function namesTarget(call: SyntaxNode): boolean {
  const object = objectLiteral(((call.arguments as SyntaxNode[]) ?? [])[0]);
  if (!object) return false;
  const { keys } = keysOf(object);
  return keys.has("collection") || keys.has("slug");
}

/**
 * Whether a computed method, `owner[op](…)`, is called on the Direct API, one
 * of its namespaces, or a plugin service.
 */
function computedReachesServer(owner: unknown, bound: Bound): boolean {
  if (isNextly(owner, bound)) return true;
  const value = unwrapped(owner);
  if (!isNode(value)) return false;
  if (value.type === "Identifier") {
    const name = value.name as string;
    return bound.services.has(name) || bound.namespaces.has(name);
  }
  const namespace = memberName(value);
  const parent = unwrapped(value.object);
  return (
    (namespace !== undefined &&
      DIRECT_NAMESPACES.has(namespace) &&
      isNextly(parent, bound)) ||
    isContainer(parent, bound.containers)
  );
}

/**
 * A service rewrite, kept only in a file that imports from Nextly:
 * `client.services.users.findById(id)` elsewhere may be another API's, whose
 * arguments are not Nextly's to change, so it is listed instead.
 */
function inNextlyFile(
  decision: Decision,
  owner: unknown,
  bound: Bound
): Decision {
  if (decision.kind !== "edit") return decision;
  if (!bound.importsFromNextly) {
    return {
      kind: "list",
      reason:
        "it is a `.services` call in a file that imports nothing from Nextly, so it may be another API's: if it is a plugin's `ctx.services`, add `as: \"system\"` where the plugin acts for itself",
    };
  }
  // A container the file never ties to a plugin's own context may be another
  // API's of the same shape, whatever else the file imports.
  return ownerProven(owner, bound)
    ? decision
    : {
        kind: "list",
        reason:
          "it reaches `.services` on something not known to be a plugin's context (one typed `PluginContext`, or a hook's parameter in `definePlugin`): if it is one, add `as: \"system\"` where the plugin acts for itself",
      };
}

/** What the codemod does with a call to a plugin service, `owner.method(...)`. */
function serviceCallDecision(
  source: string,
  call: SyntaxNode,
  owner: unknown,
  method: string,
  bound: Bound
): Decision | undefined {
  const listed = serviceOwnerListing(owner, method, bound);
  if (listed) return listed;
  const service = serviceReached(owner, method, bound);
  if (!service) return undefined;
  if (!("list" in service)) {
    const ignoredItsCaller =
      service.service === "users" ||
      (service.service === "media" &&
        Object.hasOwn(MEDIA_READ_OPTIONS_AT, method));
    return inNextlyFile(
      serviceDecision(source, call, service.at, ignoredItsCaller),
      owner,
      bound
    );
  }
  // Options that already say who the call is made as need nothing.
  const named =
    service.at === undefined
      ? undefined
      : objectLiteral(((call.arguments as SyntaxNode[]) ?? [])[service.at]);
  if (named && accessSaid(named, SERVICE_ACCESS).said === "stated") {
    return { kind: "leave" };
  }
  return { kind: "list", reason: service.list };
}

/**
 * A rewrite of a call on the shared instance, kept unless another file
 * configures that instance with `requireNextly(config)`, whose default its
 * calls follow, which this file cannot see: then it is listed.
 */
function sharedEdit(decision: Decision, bound: Bound): Decision {
  if (decision.kind !== "edit" || bound.sharedConfiguredIn === undefined) {
    return decision;
  }
  return {
    kind: "list",
    reason: `the shared instance is configured with \`requireNextly(config)\` in ${bound.sharedConfiguredIn}, whose default its calls follow: where one must skip the rules, add \`overrideAccess: true\``,
  };
}

/** What the codemod does with `call`, or undefined for a call that is not a server call. */
function decide(
  source: string,
  call: SyntaxNode,
  bound: Bound
): Decision | undefined {
  const refused = trustedSharedDefault(call, bound.getters);
  if (refused) return refused;
  const member = calledMember(call);
  if (!member) return undefined;
  const { owner, method } = member;

  // `nextly[operation](...)`: which method runs is decided at run time.
  if (member.computed) {
    return computedReachesServer(owner, bound)
      ? { kind: "list", reason: "the method it calls is chosen at run time" }
      : undefined;
  }
  // `const { users } = nextly; users.find(…)`: a namespace taken off.
  if (
    isNode(owner) &&
    owner.type === "Identifier" &&
    bound.namespaces.has(owner.name as string)
  ) {
    return {
      kind: "list",
      reason:
        "it is made on a namespace taken off the instance: if that is the shared one, add `overrideAccess: true`",
    };
  }
  if (method === undefined) return undefined;

  // `nextly.find(...)`, `nextly.users.find(...)`: a namespace's own owner is
  // the instance where it is one; else the owner, for a top-level method.
  const { top, ofNamespace } = directHandles(owner, method);
  const instance = isNextly(ofNamespace, bound) ? ofNamespace : top;
  if (instance !== undefined && isNextly(instance, bound)) {
    return sharedEdit(directDecision(source, call), bound);
  }
  // A handle whose instance, or whose default, is not known here.
  const listed = handleListing(call, method, { top, ofNamespace }, bound);
  if (listed) return listed;
  // `ctx.services.collections.createEntry(...)`, a service the file bound
  // (`const { media } = ctx.services`), and calls to list instead.
  return serviceCallDecision(source, call, owner, method, bound);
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
 * the getter handed on as a value (`const get = requireNextly`), or a file
 * that does not parse all count, since each may configure it, and every call
 * on the shared instance is then listed rather than given trust.
 */
export function configuresSharedInstance(
  source: string,
  file: string,
  parser: typeof parse
): boolean {
  if (!source.includes("requireNextly")) return false;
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
  });
  let mentioned = false;
  walk(root, node => {
    if (
      node.type === "Identifier" &&
      names.has(node.name as string) &&
      !quiet.has(node)
    ) {
      mentioned = true;
    }
  });
  return mentioned;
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
  const { imported, local } = node;
  if (!isNode(imported) || !isNode(local)) return undefined;
  const name = imported.type === "Identifier" ? imported.name : imported.value;
  return name === "requireNextly" ? (local.name as string) : undefined;
}

/**
 * Rewrites the server calls in `source` that relied on trust by default.
 * `file` names the file, for the parser's dialect. A file that does not parse
 * comes back unchanged, with nothing rewritten.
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
  const bound = boundNames(root);
  if (options.sharedConfiguredIn !== undefined) {
    bound.sharedConfiguredIn = options.sharedConfiguredIn;
  }
  const edits: Edit[] = [];
  const rewritten: CallSite[] = [];
  const unrewritable: CallSite[] = [];
  walk(root, node => {
    if (
      node.type === "NewExpression" &&
      isNewNextly(node, bound.constructors)
    ) {
      const construction = constructionDecision(
        source,
        node,
        bound.constructors
      );
      const at = node.loc?.start ?? { line: 0, column: 0 };
      const site = { line: at.line, column: at.column + 1, call: "new Nextly" };
      if (construction.kind === "edit") {
        edits.push(...construction.edits);
        rewritten.push(site);
      } else if (construction.kind === "list") {
        unrewritable.push({ ...site, reason: construction.reason });
      }
      return;
    }
    if (
      node.type !== "CallExpression" &&
      node.type !== "OptionalCallExpression"
    )
      return;
    const decision = decide(source, node, bound);
    if (!decision || decision.kind === "leave") return;
    const start = node.loc?.start ?? { line: 0, column: 0 };
    const site = {
      line: start.line,
      column: start.column + 1,
      call: calleeText(source, node),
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
