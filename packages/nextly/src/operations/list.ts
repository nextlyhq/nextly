/**
 * The one list of operations, assembled from core's and each plugin's
 * declarations, and the read-only view every door reads: the CLI builds its
 * commands from it, the agent doors their tools, and the reference its pages.
 *
 * Assembly refuses to finish when the start-up checks find any problem, so a
 * process never runs with two operations behind one name or with a
 * declaration that leaves a fact out.
 *
 * @module operations/list
 * @experimental
 */
import { NextlyError } from "../errors/nextly-error";

import type { OperationDefinition } from "./definition";
import {
  pluginClaimProblems,
  type PluginClaims,
  type PluginOwnership,
} from "./plugin-claims";
import {
  RUN_EXIT_CODES,
  type OperationRunDependencies,
  type OperationRunOutcome,
  type OperationRunRequest,
} from "./run/request";
import {
  checkOperation,
  runOperation,
  type RunnableOperation,
} from "./run/run-operation";
import {
  operationListProblems,
  type OperationContribution,
} from "./start-up-checks";
import { toolNameProblems } from "./tool-names";

/** An operation's own code, which only the run path calls. */
const HANDLERS = ["plan", "run"] as const;

/**
 * An operation as the list holds it: its declaration, with the two marks that
 * are off unless declared filled in, so a reader never has to know a default.
 * Its own code (`plan` and `run`) is left out: a door runs an operation only
 * through the list's `run`, so no door can keep a copy of one that skips a
 * check.
 */
export type ListedOperation = Omit<
  OperationDefinition,
  "chatExposed" | (typeof HANDLERS)[number]
> & {
  /** Whether chat apps may see it. */
  readonly chatExposed: boolean;
};

/** The assembled list, read-only. */
export interface OperationList {
  /** Core's operations first, then each plugin's, in the order given. */
  readonly operations: readonly ListedOperation[];
  /** The operation with this ID. */
  byId(id: string): ListedOperation | undefined;
  /** The operation these command words run, by its name or an old one. */
  byCommand(words: readonly string[]): ListedOperation | undefined;
  /**
   * Runs an operation of the list through the one run path: its input
   * checked, then the door, the person's permission, the plan and the
   * approval rules, and only then its own code.
   *
   * @experimental
   */
  run(
    request: OperationRunRequest,
    dependencies: OperationRunDependencies
  ): Promise<OperationRunOutcome>;
  /**
   * The checks a run makes before anything is read (its input, the door, the person's
   * permission), made alone: the outcome that would end the run there, or undefined where all
   * pass. For a door that must know before it starts the site's services.
   *
   * @experimental
   */
  check(request: OperationRunRequest): Promise<OperationRunOutcome | undefined>;
}

/**
 * What the list is made from: core's operations, then each plugin's, with
 * what the plugin owns that its operations may name (`plugin-claims.ts`).
 */
export interface OperationListSources {
  readonly core: readonly OperationDefinition[];
  readonly plugins?: readonly {
    readonly name: string;
    readonly operations: readonly OperationDefinition[];
    readonly owns: PluginOwnership;
  }[];
}

/**
 * How a copy treats an object that is not an array:
 * - `facts`: every object becomes plain data, its own fields copied and its
 *   class dropped, for the fields the checks judge (doors, effects,
 *   permission, ...). The list reads these as data, so a class instance there
 *   is snapshotted rather than left as the declarer's live object.
 * - `values`: only object literals are copied; any other object (a Date, a
 *   Map, a Set, a typed array, a schema, a class with private fields) is kept
 *   as given, for the fields that carry values rather than state facts
 *   (examples and raise rules). Such objects keep their data in internal slots
 *   or private fields that no copy of their own fields carries, so a copy would
 *   answer nothing: the example would no longer parse, or a raise rule's
 *   `applies` would throw.
 */
type CopyMode = "facts" | "values";

/** Whether `value` was written as an object literal, or made with no prototype. */
function isObjectLiteral(value: object): boolean {
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/**
 * Whether a copy by `mode` keeps the object `value` as given: as `values`, any
 * object that is neither an array nor a literal.
 */
function keptAsGiven(value: object, mode: CopyMode): boolean {
  return mode === "values" && !Array.isArray(value) && !isObjectLiteral(value);
}

/**
 * The empty copy `value`'s fields are put into: an array for an array; for a
 * literal, an object with its prototype (Object's, or none); and for a class
 * instance in a fact, a plain object.
 */
function emptyCopyOf(value: object): Record<string, unknown> | unknown[] {
  if (Array.isArray(value)) return [];
  return isObjectLiteral(value)
    ? (Object.create(Object.getPrototypeOf(value) as object | null) as Record<
        string,
        unknown
      >)
    : {};
}

/**
 * A frozen deep copy of `value` by `mode`, at every depth. Anything that is not
 * an object is kept as it is (a function included, which the list calls rather
 * than reads), and so is an object `keptAsGiven` keeps.
 */
function frozenCopy<T>(
  value: T,
  mode: CopyMode,
  copies = new Map<object, object>()
): T {
  if (typeof value !== "object" || value === null) return value;
  if (keptAsGiven(value, mode)) return value;
  const source: object = value;
  const done = copies.get(source);
  if (done) return done as T;
  const copy = emptyCopyOf(source);
  copies.set(source, copy);
  if (Array.isArray(source) && Array.isArray(copy)) {
    // Every index, holes included: a hole becomes `undefined`, which the
    // checks then refuse like any other missing entry.
    for (let index = 0; index < source.length; index++) {
      copy.push(frozenCopy<unknown>(source[index], mode, copies));
    }
  } else {
    for (const [key, entry] of Object.entries(source)) {
      // Defined rather than assigned, so a key such as `__proto__` stays a
      // key of its own instead of reaching the object's prototype.
      Object.defineProperty(copy, key, {
        value: frozenCopy(entry, mode, copies),
        enumerable: true,
      });
    }
  }
  return Object.freeze(copy) as T;
}

/** The two fields that hold schemas, kept as given whatever they are made of. */
const SCHEMA_FIELDS: ReadonlySet<string> = new Set(["input", "output"]);

/** The fields that carry values rather than state facts, copied as `values`. */
const VALUE_FIELDS: ReadonlySet<string> = new Set(["examples", "raise"]);

/**
 * A declaration as the list checks and serves it: a frozen copy of its own
 * fields, made whatever kind of object it was declared as. Its schemas are
 * kept as given (their marker may not be a property a copy would carry over),
 * its examples and raise rules are copied as `values`, and every other field
 * is copied as `facts`. A declarer that keeps its object and changes it later
 * (pushing a door, say) changes nothing the checks passed.
 */
function copyDeclaration(op: unknown): unknown {
  if (typeof op !== "object" || op === null) return op;
  const copy: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(op)) {
    Object.defineProperty(copy, key, {
      value: SCHEMA_FIELDS.has(key)
        ? entry
        : frozenCopy<unknown>(
            entry,
            VALUE_FIELDS.has(key) ? "values" : "facts"
          ),
      enumerable: true,
    });
  }
  return Object.freeze(copy);
}

/** Each declaration in `operations` copied, or `operations` as given when it is not a list. */
function copyOperations(operations: unknown): OperationDefinition[] {
  const copied: unknown = Array.isArray(operations)
    ? Object.freeze(Array.from(operations, copyDeclaration))
    : operations;
  // The checks refuse a value that is not a list, and each entry that is not
  // a declaration, by name.
  return copied as OperationDefinition[];
}

/**
 * Who registered operations, as plain JavaScript may have given them: a
 * contribution for each plugin entry that is an object, and the problems with
 * the rest.
 */
function pluginContributions(plugins: unknown): {
  contributions: OperationContribution[];
  claims: PluginClaims[];
  problems: string[];
} {
  if (plugins === undefined) {
    return { contributions: [], claims: [], problems: [] };
  }
  if (!Array.isArray(plugins)) {
    return {
      contributions: [],
      claims: [],
      problems: ["The plugins given are not a list"],
    };
  }
  const contributions: OperationContribution[] = [];
  const claims: PluginClaims[] = [];
  const problems: string[] = [];
  Array.from(plugins).forEach((plugin: unknown, index) => {
    if (typeof plugin !== "object" || plugin === null) {
      problems.push(`Plugin entry ${index + 1} is not an object`);
      return;
    }
    const name: unknown = "name" in plugin ? plugin.name : undefined;
    const operations: unknown =
      "operations" in plugin ? plugin.operations : undefined;
    const copied = copyOperations(operations);
    contributions.push({
      // A name that is not text is refused by the checks, by name.
      source: { kind: "plugin", name: name as string },
      operations: copied,
    });
    // A plugin with no name is refused as a whole; it claims nothing.
    if (
      typeof name === "string" &&
      name.trim().length > 0 &&
      Array.isArray(copied)
    ) {
      claims.push({
        name,
        operations: copied,
        owns: ownershipOf("owns" in plugin ? plugin.owns : undefined),
      });
    }
  });
  return { contributions, claims, problems };
}

/** The text entries of `value`, or none when it is not a list. */
function textsOf(value: unknown): readonly string[] {
  return Array.isArray(value)
    ? Object.freeze(value.filter(entry => typeof entry === "string"))
    : [];
}

/**
 * What a plugin entry says it owns, as plain JavaScript may have given it: a
 * value that is not a list owns nothing, so every name it would allow is
 * refused rather than let through.
 */
function ownershipOf(owns: unknown): PluginOwnership {
  const given = (
    typeof owns === "object" && owns !== null ? owns : {}
  ) as Partial<Record<keyof PluginOwnership, unknown>>;
  return {
    collections: textsOf(given.collections),
    permissions: textsOf(given.permissions),
  };
}

/**
 * The key a run of command words is found by. Each word stays a word, so
 * `["posts list"]` is not `["posts", "list"]`.
 */
function wordsKey(words: readonly string[]): string {
  return JSON.stringify(words);
}

function listed(op: OperationDefinition): ListedOperation {
  const facts = Object.fromEntries(
    Object.entries(op).filter(
      ([key]) => !(HANDLERS as readonly string[]).includes(key)
    )
  ) as Omit<OperationDefinition, (typeof HANDLERS)[number]>;
  return Object.freeze({
    ...facts,
    chatExposed: op.chatExposed === true,
  });
}

/** `op` as the run path reads it: what the list shows, and its own code. */
function runnable(
  op: OperationDefinition,
  shown: ListedOperation
): RunnableOperation {
  return Object.freeze({ ...shown, plan: op.plan, run: op.run });
}

/**
 * The words core's own commands lead with, for judging the plugins' nouns:
 * read from the command line's program only when a plugin lists operations,
 * so a list of core's alone loads none of it.
 */
async function coreCommandWordsFor(
  claims: readonly PluginClaims[]
): Promise<ReadonlySet<string>> {
  if (claims.every(claim => claim.operations.length === 0)) return new Set();
  const { coreCommandWords } = await import("../cli/core-command-words");
  return coreCommandWords();
}

/**
 * Checks every declaration and assembles the list, or refuses with every
 * problem found, each naming the operation and where it came from.
 *
 * @throws NextlyError (`INVALID_INPUT`) when any start-up check fails.
 */
export async function assembleOperationList(
  sources: OperationListSources
): Promise<OperationList> {
  const plugins = pluginContributions(sources.plugins);
  const core = copyOperations(sources.core);
  const contributions: OperationContribution[] = [
    { source: { kind: "core" }, operations: core },
    ...plugins.contributions,
  ];
  const declared = [
    ...plugins.problems,
    ...(await operationListProblems(contributions)),
    // What each plugin's operations claim: their nouns, beside core's and
    // the other plugins', and the permissions they need.
    ...pluginClaimProblems(
      Array.isArray(core) ? core : [],
      plugins.claims,
      await coreCommandWordsFor(plugins.claims)
    ),
  ];
  // Agent tool names are judged across the whole list, so two operations that
  // would answer to one name are refused, naming both. They are judged once
  // every declaration is sound: a name made from command words the checks
  // already refused would only say the same problem twice.
  const problems =
    declared.length > 0 ? declared : toolNameProblems(contributions);
  if (problems.length > 0) {
    throw NextlyError.invalidInput({
      message: [
        `Nextly can't start: the operation list has ${problems.length === 1 ? "a problem" : `${problems.length} problems`}.`,
        ...problems.map(problem => `- ${problem}`),
      ].join("\n"),
      logContext: { problems },
    });
  }

  const declarations = contributions.flatMap(({ operations: ops }) => ops);
  const operations = Object.freeze(declarations.map(listed));
  const byId = new Map(operations.map(op => [op.id, op]));
  // Each operation's own code, kept here rather than on what the list shows.
  const runnables = new Map(
    declarations.map((op, index) => [op.id, runnable(op, operations[index])])
  );
  // The checks above refused any two claims on one set of words, so each key
  // has one operation.
  const byWords = new Map<string, ListedOperation>();
  for (const op of operations) {
    byWords.set(wordsKey(op.command), op);
    for (const alias of op.aliases) byWords.set(wordsKey(alias.command), op);
  }
  return Object.freeze({
    operations,
    byId: (id: string) => byId.get(id),
    byCommand: (words: readonly string[]) => byWords.get(wordsKey(words)),
    run: (
      request: OperationRunRequest,
      dependencies: OperationRunDependencies
    ) => runListed(runnables.get(request.operation), request, dependencies),
    check: (request: OperationRunRequest) => {
      const op = runnables.get(request.operation);
      return op === undefined
        ? Promise.resolve(unknownOperation(request))
        : checkOperation(op, request);
    },
  });
}

/**
 * A run of the operation `request` names, or the answer that the list has
 * none by that ID: invalid input, since nothing about the site needs fixing.
 */
function runListed(
  op: RunnableOperation | undefined,
  request: OperationRunRequest,
  dependencies: OperationRunDependencies
): Promise<OperationRunOutcome> {
  if (op === undefined) return Promise.resolve(unknownOperation(request));
  return runOperation(op, request, dependencies);
}

/** The answer that the list has no operation by the ID `request` names: invalid input. */
function unknownOperation(request: OperationRunRequest): OperationRunOutcome {
  return {
    status: "invalid",
    exitCode: RUN_EXIT_CODES.invalid,
    result: null,
    error: NextlyError.invalidInput({
      message: `No operation has the ID "${request.operation}".`,
      logContext: { operation: request.operation },
    }),
  };
}
