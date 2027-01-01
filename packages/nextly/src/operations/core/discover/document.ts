/**
 * The commands document: every command a project offers, as data. `nextly commands --json` gives
 * it as its result, and a site's command door serves the same document for the operations that
 * door runs, so a command line can check a site's version and commands before using one. Both
 * build it here and read it with the one schema here, which is also published as a JSON Schema
 * (`schemas/commands/v1.json` in the package).
 *
 * An operation's entry carries every fact its declaration states: its ID, words, old names,
 * summary, description, the JSON Schemas of its input and output, its level, effects, doors,
 * AI-app mark, permission, examples, exit codes, docs link, source, stability and agent tool
 * name. A command still registered by hand carries what its help says: its words, other names,
 * summary, usage and flags.
 *
 * @module operations/core/discover/document
 * @experimental
 */
import { z } from "zod";

import {
  publishedJsonSchema,
  secretStdinFlag,
} from "../../../cli/render/input-flags";
import type { HandCommand } from "../../../cli/render/program-commands";
import { SHARED_EXIT_CODES } from "../../definition";
import type { ListedOperation } from "../../list";
import { derivedToolName } from "../../tool-names";

/**
 * The name and version of the document's shape. A field is never removed or given a new meaning
 * without a new version.
 *
 * @experimental
 */
export const COMMANDS_DOCUMENT_SCHEMA = "nextly.commands/1";

/** A word a later release may add to (a level, a door, a permission's kind). */
const WORD = z.string().regex(/^[a-z][a-z0-9-]{0,31}$/);

/** A command's words, as typed after `nextly`. */
const WORDS = z.array(z.string().min(1)).min(1);

/** A JSON Schema, or null where the operation's schema publishes none. */
const JSON_SCHEMA = z.record(z.string(), z.unknown()).nullable();

/** An exit code and what it means for the command. */
const EXIT_CODE = z.object({
  code: z.number().int().min(0),
  meaning: z.string(),
});

/** Where a command comes from: core, or a plugin by its package name. */
const SOURCE = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("core") }),
  z.object({ kind: z.literal("plugin"), name: z.string().min(1) }),
]);

/** An operation's entry: every fact its declaration states. */
const OPERATION_ENTRY = z.object({
  kind: z.literal("operation"),
  id: z.string().min(1),
  /** The version of its result's shape. */
  version: z.number().int().min(1),
  /** The name its `--json` document's `schema` field carries: `nextly.<id>/<version>`. */
  schema: z.string(),
  command: WORDS,
  aliases: z.array(
    z.object({
      command: WORDS,
      addedIn: z.string(),
      removableFrom: z.string(),
    })
  ),
  summary: z.string(),
  description: z.string(),
  /** The input fields it takes as words after its own, in order. */
  arguments: z.array(z.string()),
  input: JSON_SCHEMA,
  output: JSON_SCHEMA,
  level: WORD,
  /** The cases that raise a run's level, each in words. */
  raises: z.array(z.object({ when: z.string(), level: WORD })),
  effects: z.object({
    destroys: z.boolean(),
    idempotent: z.boolean(),
    outside: z.boolean(),
    spendsAi: z.boolean(),
  }),
  doors: z.array(WORD),
  /** Whether AI apps may see it. */
  chatExposed: z.boolean(),
  /**
   * Whether coding tools are served it through `nextly mcp`, though AI apps may not see it. Absent
   * where they aren't, or where AI apps may see it too. @experimental
   */
  codingTools: z.boolean().optional(),
  permission: z.object({
    kind: WORD,
    /** The permission, spelled as stored, where it needs one. */
    name: z.string().optional(),
    /**
     * What it does to the collection or Single its input names, where its permission is made from
     * the two (`entity`): `read` needs `read-posts` for `posts`. @experimental
     */
    action: WORD.optional(),
    /** Why it needs none, where it needs none. */
    reason: z.string().optional(),
  }),
  dryRun: z.boolean(),
  long: z.boolean(),
  /** Whether it reads or writes a collection's or Single's content; null where it touches none. */
  content: z.enum(["read", "write"]).nullable(),
  examples: z.array(z.object({ summary: z.string(), input: z.unknown() })),
  /**
   * The input fields that carry a secret, each with the flag and the
   * variable its command reads it from: never a flag of its own, nor a
   * `--data` key. Absent where it takes none. @experimental
   */
  secretInputs: z
    .array(
      z.object({ field: z.string(), stdinFlag: z.string(), env: z.string() })
    )
    .optional(),
  /** The codes every command shares, then the codes it adds, lowest first. */
  exitCodes: z.array(EXIT_CODE),
  docs: z.string().nullable(),
  source: SOURCE,
  stability: WORD,
  /** The name agents call it by. */
  toolName: z.string(),
});

/** A command still registered by hand: what its help says. */
const HAND_ENTRY = z.object({
  kind: z.literal("command"),
  command: WORDS,
  aliases: z.array(WORDS),
  summary: z.string(),
  usage: z.string(),
  flags: z.array(z.object({ flags: z.string(), description: z.string() })),
  source: SOURCE,
});

/**
 * The commands document's shape.
 *
 * `scope` says what the list covers: a project's (its folder and configuration file), a folder
 * outside any project (core's commands alone), or a site's command door (the operations it runs).
 *
 * @experimental
 */
export const CommandsDocumentSchema = z.object({
  schema: z.literal(COMMANDS_DOCUMENT_SCHEMA),
  nextly: z.object({ version: z.string() }),
  scope: z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("project"),
      folder: z.string(),
      config: z.string(),
    }),
    z.object({ kind: z.literal("outside-project"), folder: z.string() }),
    z.object({ kind: z.literal("site") }),
  ]),
  /**
   * What the list was narrowed to, where it was: the words of one command or group, and the words
   * searched for. Absent from a list that holds every command.
   */
  query: z
    .object({ words: z.array(z.string()), search: z.string().nullable() })
    .optional(),
  commands: z.array(
    z.discriminatedUnion("kind", [OPERATION_ENTRY, HAND_ENTRY])
  ),
  /** What a reader should know about the list, such as what appears only inside a project. */
  notes: z.array(z.string()),
});

/**
 * A commands document.
 *
 * @experimental
 */
export type CommandsDocument = z.output<typeof CommandsDocumentSchema>;

/**
 * One entry of a commands document.
 *
 * @experimental
 */
export type CommandEntry = CommandsDocument["commands"][number];

/**
 * The document's JSON Schema, as the package publishes it. Read as the shape a reader accepts
 * (`io: "input"`), so its objects stay open: a later release adds fields without a new version,
 * and a reader holding this schema must still accept them.
 *
 * @experimental
 */
export function commandsDocumentJsonSchema(): Record<string, unknown> {
  const { $schema, ...shape } = z.toJSONSchema(CommandsDocumentSchema, {
    target: "draft-2020-12",
    io: "input",
  });
  return {
    $schema,
    $id: "https://nextlyhq.com/schemas/commands/v1.json",
    title: "Nextly commands document",
    ...shape,
  };
}

/** The shared exit codes and `own`, lowest first. */
function exitCodesOf(own: ListedOperation["exitCodes"]) {
  const shared = Object.entries(SHARED_EXIT_CODES).map(([code, meaning]) => ({
    code: Number(code),
    meaning,
  }));
  // An operation may say what its own 2 means; it then replaces the shared wording.
  const ownCodes = new Set(own.map(({ code }) => code));
  return [
    ...shared.filter(({ code }) => !ownCodes.has(code)),
    ...own.map(({ code, meaning }) => ({ code, meaning })),
  ].sort((a, b) => a.code - b.code);
}

/**
 * `op`'s entry: every fact its declaration states, its schemas as JSON Schemas.
 *
 * @experimental
 */
export function operationEntry(op: ListedOperation): CommandEntry {
  const permission =
    op.permission.kind === "permission"
      ? { kind: "permission", name: op.permission.name }
      : {
          kind: op.permission.kind,
          ...(op.permission.kind === "entity"
            ? { action: op.permission.action }
            : {}),
          reason: op.permission.reason,
        };
  return {
    kind: "operation",
    id: op.id,
    version: op.version,
    schema: `nextly.${op.id}/${op.version}`,
    command: [...op.command],
    aliases: op.aliases.map(alias => ({
      command: [...alias.command],
      addedIn: alias.addedIn,
      removableFrom: alias.removableFrom,
    })),
    summary: op.summary,
    description: op.description,
    arguments: [...(op.positional ?? [])],
    input: publishedJsonSchema(op.input, "input") ?? null,
    output: publishedJsonSchema(op.output, "output") ?? null,
    level: op.level,
    raises: (op.raise ?? []).map(rule => ({
      when: rule.when,
      level: rule.level,
    })),
    effects: { ...op.effects },
    doors: [...op.doors],
    chatExposed: op.chatExposed,
    ...(op.codingTools === true ? { codingTools: true } : {}),
    permission,
    dryRun: op.dryRun,
    long: op.long,
    content: op.content ?? null,
    examples: op.examples.map(example => ({
      summary: example.summary,
      input: withSecretsFromStdin(example.input, op.secretInputs ?? []),
    })),
    ...((op.secretInputs ?? []).length === 0
      ? {}
      : {
          secretInputs: (op.secretInputs ?? []).map(secret => ({
            field: secret.field,
            stdinFlag: secretStdinFlag(secret.field),
            env: secret.env,
          })),
        }),
    exitCodes: exitCodesOf(op.exitCodes),
    docs: op.docs ?? null,
    source:
      op.source.kind === "core"
        ? { kind: "core" }
        : { kind: "plugin", name: op.source.name },
    stability: op.stability,
    toolName: op.toolName ?? derivedToolName(op.command),
  };
}

/**
 * An example's input with each secret field shown as read from standard
 * input, never as a value: an example's value is copied, and a key typed
 * where one was shown would reach shell history.
 */
function withSecretsFromStdin(
  input: unknown,
  secrets: readonly { readonly field: string; readonly env: string }[]
): unknown {
  if (secrets.length === 0 || typeof input !== "object" || input === null) {
    return input;
  }
  const shown: Record<string, unknown> = { ...input };
  for (const secret of secrets) {
    if (secret.field in shown) {
      shown[secret.field] =
        `<from standard input: ${secretStdinFlag(secret.field)}, or ${secret.env}>`;
    }
  }
  return shown;
}

/**
 * The entry of a command still registered by hand.
 *
 * @experimental
 */
export function handEntry(command: HandCommand): CommandEntry {
  return {
    kind: "command",
    command: [...command.command],
    aliases: command.aliases.map(alias => [...alias]),
    summary: command.summary,
    usage: command.usage,
    flags: command.flags.map(flag => ({ ...flag })),
    source: { kind: "core" },
  };
}

/**
 * The commands document a site's command door serves: the site's Nextly version and each
 * operation of its list the door runs (those that declare the `site` door), in the list's order.
 *
 * @experimental
 */
export function siteCommandsDocument(facts: {
  version: string;
  operations: readonly ListedOperation[];
}): CommandsDocument {
  return {
    schema: COMMANDS_DOCUMENT_SCHEMA,
    nextly: { version: facts.version },
    scope: { kind: "site" },
    commands: facts.operations
      .filter(op => op.doors.includes("site"))
      .map(operationEntry),
    notes: [],
  };
}
