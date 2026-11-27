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
 *   `as: "system"`. One naming a `user` was already checked as that user, and
 *   is left as it is.
 *
 * What it cannot rewrite without changing what the code means is listed, not
 * guessed at: a method chosen at run time, arguments spread into the call,
 * and plugin service options held in a variable (which may name a `user`, and
 * would be made trusted by an `as` in front of them).
 *
 * Which calls it reads as server calls: methods of an expression named
 * `nextly` (`nextly.find`, `req.nextly.find`, `t.nextly.users.find`), of
 * `getNextly()`, `getCachedNextly()` and `requireNextly()`, and of a name a
 * file binds to one of those; and the services reached through `.services`.
 * Only methods whose access the default decides are touched.
 *
 * Pure: text in, text out. Reading and writing files is the command's.
 *
 * @module cli/commands/codemods/checked-server-calls
 */
import type { parse } from "@babel/parser";

import {
  COLLECTION_OPTIONS_AT,
  MEDIA_OPTIONS_AT,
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
export const DIRECT_METHODS: ReadonlySet<string> = new Set([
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
 * by it (a person's notices and a private file always name their caller), so
 * their calls are left alone. `trash` reads it as the others do.
 */
export const DIRECT_NAMESPACES: ReadonlySet<string> = new Set([
  "access",
  "apiKeys",
  "contentEvents",
  "email",
  "emailDeliveries",
  "emailProviders",
  "emailTemplates",
  "fieldGroups",
  "forms",
  "media",
  "permissions",
  "releases",
  "roles",
  "translations",
  "trash",
  "userFields",
  "users",
  "versions",
  "workflows",
]);

/** The functions that hand out the Direct API. */
const NEXTLY_GETTERS: ReadonlySet<string> = new Set([
  "getNextly",
  "getCachedNextly",
  "requireNextly",
]);

/**
 * Where each plugin service method takes its options, from the tables the
 * services themselves resolve options by, so the two never disagree.
 */
const SERVICE_OPTIONS_AT: Readonly<
  Record<string, Readonly<Record<string, number>>>
> = {
  collections: COLLECTION_OPTIONS_AT,
  media: MEDIA_OPTIONS_AT,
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

/** A call of one of the functions that hand out the Direct API. */
function isGetterCall(node: unknown): boolean {
  const call = unwrapped(node);
  if (!isNode(call)) return false;
  if (
    call.type !== "CallExpression" &&
    call.type !== "OptionalCallExpression"
  ) {
    return false;
  }
  const callee = unwrapped(call.callee);
  if (isNode(callee) && callee.type === "Identifier") {
    return NEXTLY_GETTERS.has(callee.name as string);
  }
  const name = memberName(callee);
  return name !== undefined && NEXTLY_GETTERS.has(name);
}

/** Whether `node` is the Direct API: a getter's call, a name bound to one, or anything named `nextly`. */
function isNextly(node: unknown, bound: ReadonlySet<string>): boolean {
  const value = unwrapped(node);
  if (!isNode(value)) return false;
  if (value.type === "Identifier") return bound.has(value.name as string);
  if (memberName(value) === "nextly") return true;
  return isGetterCall(value);
}

/** The names a file binds to the Direct API: `nextly`, and `const api = await getNextly()`. */
function boundNames(root: SyntaxNode): Set<string> {
  const names = new Set(["nextly"]);
  walk(root, node => {
    if (node.type !== "VariableDeclarator") return;
    const id = node.id;
    if (!isNode(id) || id.type !== "Identifier") return;
    if (
      isGetterCall(node.init) ||
      memberName(unwrapped(node.init)) === "nextly"
    ) {
      names.add(id.name as string);
    }
  });
  return names;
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

/** The property names an object literal writes itself, and whether it spreads anything in. */
function keysOf(object: SyntaxNode): { keys: Set<string>; spreads: boolean } {
  const keys = new Set<string>();
  let spreads = false;
  for (const property of (object.properties as unknown[]) ?? []) {
    if (!isNode(property)) continue;
    if (property.type === "SpreadElement") {
      spreads = true;
      continue;
    }
    const key = property.key;
    if (property.computed !== true && isNode(key)) {
      if (key.type === "Identifier") keys.add(key.name as string);
      if (key.type === "StringLiteral") keys.add(key.value as string);
    }
  }
  return { keys, spreads };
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
  // On a line of its own: the same line break and indentation as the first entry.
  if (newline !== -1) {
    return {
      start: first,
      end: first,
      text: `${entry},${between.slice(newline)}`,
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
    const { keys } = keysOf(object);
    // Already says, or is made as a plugin's person, which is never trusted.
    if (keys.has("overrideAccess") || keys.has("principal"))
      return { kind: "leave" };
    return {
      kind: "edit",
      edits: [firstEntry(source, object, "overrideAccess: true")],
    };
  }
  // Options held in a variable or built by an expression: spread after the
  // trust, as the old default sat under them. Written around the expression,
  // never over it, so a call inside it can be rewritten too.
  const simple =
    options.type === "Identifier" || options.type === "MemberExpression";
  const start = options.start as number;
  const end = options.end as number;
  return {
    kind: "edit",
    edits: [
      {
        start,
        end: start,
        text: `{ overrideAccess: true, ...${simple ? "" : "("}`,
      },
      { start: end, end, text: simple ? " }" : ") }" },
    ],
  };
}

/** A plugin service call: `as: "system"` where it named no caller and no `as`. */
function serviceDecision(
  source: string,
  call: SyntaxNode,
  at: number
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
  if (keys.has("as") || keys.has("user") || keys.has("principal")) {
    return { kind: "leave" };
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
  Object.keys(COLLECTION_OPTIONS_AT).filter(
    name => !["count", "createMany", "updateMany"].includes(name)
  )
);

/** The name an expression is known by: a variable's, or a member's. */
function nameOf(node: unknown): string | undefined {
  if (isNode(node) && node.type === "Identifier") return node.name as string;
  return memberName(node);
}

/**
 * Where a plugin service method `method` of `owner` takes its options, or
 * undefined where `owner` is not a plugin service: a service reached through
 * `.services` (any method of its table), or the collection service by itself
 * (only its own method names).
 */
function serviceReached(
  owner: unknown,
  method: string
): { at: number } | undefined {
  const name = nameOf(owner);
  if (name === undefined || !Object.hasOwn(SERVICE_OPTIONS_AT, name))
    return undefined;
  const positions = SERVICE_OPTIONS_AT[name];
  if (!Object.hasOwn(positions, method)) return undefined;
  const parent =
    isNode(owner) && owner.type !== "Identifier"
      ? unwrapped(owner.object)
      : undefined;
  if (nameOf(parent) === "services") return { at: positions[method] };
  return name === "collections" && COLLECTION_OWN_METHODS.has(method)
    ? { at: positions[method] }
    : undefined;
}

/** What the codemod does with `call`, or undefined for a call that is not a server call. */
function decide(
  source: string,
  call: SyntaxNode,
  bound: ReadonlySet<string>
): Decision | undefined {
  const callee = unwrapped(call.callee);
  if (!isNode(callee)) return undefined;
  if (
    callee.type !== "MemberExpression" &&
    callee.type !== "OptionalMemberExpression"
  ) {
    return undefined;
  }
  const owner = unwrapped(callee.object);
  const method = memberName(callee);

  // `nextly[operation](...)`: which method runs is decided at run time.
  if (callee.computed === true) {
    if (isNextly(owner, bound)) {
      return {
        kind: "list",
        reason: "the method it calls is chosen at run time",
      };
    }
    return undefined;
  }
  if (method === undefined) return undefined;

  // `nextly.find(...)`
  if (DIRECT_METHODS.has(method) && isNextly(owner, bound)) {
    return directDecision(source, call);
  }
  // `nextly.users.find(...)`
  const namespace = memberName(owner);
  if (
    namespace !== undefined &&
    DIRECT_NAMESPACES.has(namespace) &&
    isNextly(unwrapped((owner as SyntaxNode).object), bound)
  ) {
    return directDecision(source, call);
  }
  // `ctx.services.collections.createEntry(...)`, and the collection service
  // handed on by itself (`deps.collections.updateEntry(...)`,
  // `collections.findEntryById(...)`), known by its own method names.
  const service = serviceReached(owner, method);
  if (service) return serviceDecision(source, call, service.at);
  return undefined;
}

/** The parser `parse` reads a file with, for its extension. */
function parserPlugins(file: string): ("typescript" | "jsx")[] {
  if (/\.(tsx)$/.test(file)) return ["typescript", "jsx"];
  if (/\.(ts|mts|cts)$/.test(file)) return ["typescript"];
  return ["jsx"];
}

/**
 * Rewrites the server calls in `source` that relied on trust by default.
 * `file` names the file, for the parser's dialect. A file that does not parse
 * comes back unchanged, with nothing rewritten.
 */
export function rewriteCheckedServerCalls(
  source: string,
  file: string,
  parser: typeof parse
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
  const edits: Edit[] = [];
  const rewritten: CallSite[] = [];
  const unrewritable: CallSite[] = [];
  walk(root, node => {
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
