/**
 * The flags that carry a built command's own input, and the input a run of it was given.
 *
 * An operation's input is what its schema parses. A command takes it two ways, which can be mixed:
 * - `--data <json>`: the input as one JSON object;
 * - a field flag for each top-level field whose value is a string, a number or a yes/no, read
 *   from the JSON Schema the input schema publishes (Standard JSON Schema): `--title Spring`,
 *   `--count 3`, `--featured`. A field whose flag another flag of the command, or of the program,
 *   already answers to is given through `--data` (or that flag, for the shared ones below).
 *
 * The shared flags that are input (`--fields`, `--limit`, `--after`, `--all`, `--locale`,
 * `--reveal`) go into the input under their own names, so every command reads them one way. The
 * run's own controls (`--json`, `--dry-run`, `--no-wait`, `--site`) never do.
 *
 * A command that saves the fields of one collection or Single takes a flag for each plain one of
 * them besides (`valueFlags`): `--title Spring`, and `--body-file spring.md` for a rich text, whose
 * file holds its Markdown. Their values go into the input's own `fields`, beside those `--data`
 * gives there.
 *
 * A command whose input schema publishes no fields takes none of this: given anyway, a flag would
 * be refused as unknown rather than taken and ignored. One whose schema publishes nothing to read
 * its fields from takes `--data` alone, its keys left for the schema to judge.
 *
 * @module cli/render/input-flags
 * @experimental
 */
import { readFileSync } from "node:fs";

import { InvalidArgumentError, Option, type Command } from "commander";

import { NextlyError } from "../../errors/nextly-error";
import {
  SECRET_NOT_READ,
  type OperationDefinition,
  type OperationSecretInput,
} from "../../operations/definition";

/** The help line of `--data`, and of each field flag, by its field. */
export const INPUT_FLAG_HELP = Object.freeze({
  data: "The input, as JSON: an object of its fields",
  field: (name: string): string => `Set "${name}" in the input`,
  value: (name: string): string => `Give the field "${name}"`,
  file: (name: string): string =>
    `Give the field "${name}" as Markdown, read from this file`,
  secret: (name: string, env: string): string =>
    `Read "${name}" from standard input (it is secret: never a flag or in --data; ${env} works too)`,
});

/** The kinds of value a field flag takes. */
type FieldKind = "string" | "number" | "boolean";

/**
 * A field of a collection or a Single whose value its command takes as a flag: as it is typed, or
 * for `file`, as the text of the file that `--<field>-file` names.
 *
 * @experimental
 */
export interface ValueFlag {
  readonly field: string;
  readonly kind: FieldKind | "file";
}

/** The input field that the values of `ValueFlag`s go into. */
const VALUES_FIELD = "fields";

/** What a command knows of its operation's input, from the schema's JSON Schema. */
type InputShape =
  /** The schema publishes no JSON Schema: `--data` alone, its keys unchecked here. */
  | { readonly kind: "unknown" }
  /**
   * An object: its fields, each with the kind of value a flag for it takes (undefined where no
   * flag can carry it), and whether it takes fields it does not name.
   */
  | {
      readonly kind: "object";
      readonly fields: ReadonlyMap<string, FieldKind | undefined>;
      readonly open: boolean;
      /** The fields that take a list of text. */
      readonly lists: ReadonlySet<string>;
      /** The fields the input must be given. */
      readonly required: ReadonlySet<string>;
    };

/** The shared flags that are input, by the input field each one sets. */
const SHARED_INPUT_FLAGS: Readonly<Record<string, string>> = Object.freeze({
  fields: "--fields",
  limit: "--limit",
  after: "--after",
  all: "--all",
  locale: "--locale",
  reveal: "--reveal",
});

/** Flags no field may take: the run's own controls, and what every command answers to. */
const RESERVED_FLAGS: ReadonlySet<string> = new Set([
  "--json",
  "--dry-run",
  "--no-wait",
  "--wait",
  "--data",
  "--site",
  "--production-database",
  "--help",
  "--version",
]);

/** What the builder recorded of each command's input flags. */
interface CommandInput {
  readonly shape: InputShape;
  /** Each field flag's option attribute, by the field it sets. */
  readonly fieldFlags: ReadonlyMap<string, string>;
  /** Each value flag's option attribute, with the field it gives and how its value is read. */
  readonly valueFlags: ReadonlyMap<string, ValueFlag>;
  /** The fields the command takes as words after its own, in order. */
  readonly positional: readonly string[];
  /** The secret fields, each with its `--<field>-stdin` flag's attribute and its variable. */
  readonly secrets: readonly (OperationSecretInput & {
    readonly attribute: string;
    /** The hidden flag declared under the field's own name, only to refuse it. */
    readonly refused: { readonly flag: string; readonly attribute: string };
  })[];
  /**
   * The fields the command itself decides: the collection a collection's own command is of. Its
   * schema doesn't name them, so `--data` giving one is refused as a field it does not take.
   */
  readonly preset: Readonly<Record<string, string>>;
}

/**
 * Where a run's secret input is read: standard input and the environment. Replaceable in a
 * test; a real run reads this process's own.
 */
export interface SecretSources {
  /** The whole of standard input, as text. */
  stdin(): string;
  readonly env: Readonly<Record<string, string | undefined>>;
}

const PROCESS_SECRET_SOURCES: SecretSources = {
  stdin: () => readFileSync(0, "utf8"),
  get env() {
    return process.env;
  },
};

const inputOfCommand = new WeakMap<Command, CommandInput>();

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * A schema's JSON Schema, for the values it takes (`input`) or gives back (`output`), as a schema
 * that implements Standard JSON Schema publishes it (`~standard.jsonSchema`); undefined where it
 * publishes none, or fails to. The one reading of a schema's shape: the flags here and the
 * command listing both ask it.
 *
 * @experimental
 */
export function publishedJsonSchema(
  schema: unknown,
  side: "input" | "output"
): Record<string, unknown> | undefined {
  try {
    const standard: unknown = isRecord(schema)
      ? schema["~standard"]
      : undefined;
    const converter: unknown = isRecord(standard)
      ? standard.jsonSchema
      : undefined;
    const convert: unknown = isRecord(converter) ? converter[side] : undefined;
    if (typeof convert !== "function") return undefined;
    const published: unknown = Reflect.apply(convert, converter, [
      { target: "draft-2020-12" },
    ]);
    return isRecord(published) ? published : undefined;
  } catch {
    // A schema that can't say its shape is judged by its own parse alone.
    return undefined;
  }
}

/** The input schema's JSON Schema (`publishedJsonSchema`). */
function inputJsonSchema(schema: unknown): Record<string, unknown> | undefined {
  return publishedJsonSchema(schema, "input");
}

/** The kind of value a field flag for `field` takes, or undefined where no flag carries it. */
function fieldKind(field: unknown): FieldKind | undefined {
  if (!isRecord(field)) return undefined;
  switch (field.type) {
    case "string":
      return "string";
    case "number":
    case "integer":
      return "number";
    case "boolean":
      return "boolean";
    default:
      return undefined;
  }
}

/** Whether `field` is a list of text, by its JSON Schema. */
function isTextList(field: unknown): boolean {
  return (
    isRecord(field) &&
    field.type === "array" &&
    isRecord(field.items) &&
    field.items.type === "string"
  );
}

/** What `operation`'s input schema says of its shape. */
function inputShapeOf(input: unknown): InputShape {
  const json = inputJsonSchema(input);
  if (json === undefined || json.type !== "object") return { kind: "unknown" };
  const properties = isRecord(json.properties) ? json.properties : {};
  const fields = new Map<string, FieldKind | undefined>();
  const lists = new Set<string>();
  for (const [name, field] of Object.entries(properties)) {
    fields.set(name, fieldKind(field));
    if (isTextList(field)) lists.add(name);
  }
  const extra = json.additionalProperties;
  const required = new Set(
    Array.isArray(json.required)
      ? json.required.filter((name): name is string => typeof name === "string")
      : []
  );
  return {
    kind: "object",
    fields,
    open: extra !== undefined && extra !== false,
    lists,
    required,
  };
}

/**
 * Whether an input can take the field `name`: false only for a schema that names its fields and
 * not this one. The flags every list shares are offered by it, so a command shows none it refuses.
 */
export function inputTakes(input: unknown, name: string): boolean {
  const shape = inputShapeOf(input);
  return shape.kind !== "object" || shape.open || shape.fields.has(name);
}

/**
 * The flag for the field `name`: its words in lower case with hyphens (`postId` is `--post-id`),
 * or undefined for a name a flag can't spell back to it, given through `--data` instead.
 */
/**
 * The flag a secret field's value is read from standard input by: `--<field>-stdin`, or
 * `--secret-stdin` for a field no flag can carry. The one derivation the command line and the
 * commands document both use, so the document never names a flag the command lacks.
 */
export function secretStdinFlag(field: string): string {
  return `${secretFlagBase(field)}-stdin`;
}

/** A secret field's own flag, declared only to be refused, and the base of its `-stdin` flag. */
function secretFlagBase(field: string): string {
  return flagFor(field) ?? "--secret";
}

function flagFor(name: string): string | undefined {
  if (!/^[a-z][a-zA-Z0-9]*$/.test(name)) return undefined;
  const flag = `--${name.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`)}`;
  // Commander names the option by its flag in camel case; it must read back as the field.
  const back = new Option(flag).attributeName();
  return back === name ? flag : undefined;
}

/** Every long flag `command` and the commands above it already answer to. */
function flagsTaken(command: Command): Set<string> {
  const taken = new Set(RESERVED_FLAGS);
  for (let at: Command | null = command; at !== null; at = at.parent) {
    for (const option of at.options) {
      if (option.long !== undefined) taken.add(option.long);
      // `--no-color` also answers to `--color`.
      if (option.negate && option.long !== undefined) {
        taken.add(option.long.replace(/^--no-/, "--"));
      }
    }
  }
  return taken;
}

/** A number typed as a field flag's value, refused at parse time otherwise. */
function numberValue(value: string): number {
  const parsed = Number(value);
  if (value.trim() === "" || !Number.isFinite(parsed)) {
    throw new InvalidArgumentError("Give a number.");
  }
  return parsed;
}

/** The option `flag`, with the help line `help`, typed as its kind of value. */
function fieldOption(flag: string, help: string, kind: FieldKind): Option {
  if (kind === "boolean") return new Option(flag, help);
  const option = new Option(`${flag} <value>`, help);
  if (kind === "number") option.argParser(numberValue);
  return option;
}

/**
 * Adds to `command` a flag for each field of `shape` a flag can carry and no other flag already
 * answers to, answering each flag's option attribute by the field it sets.
 */
function addFieldFlags(
  command: Command,
  shape: Extract<InputShape, { kind: "object" }>,
  words: ReadonlySet<string>,
  secret: ReadonlySet<string>
): Map<string, string> {
  const fieldFlags = new Map<string, string>();
  const taken = flagsTaken(command);
  for (const [name, kind] of shape.fields) {
    // A field the command takes as a word takes no flag besides, and a secret one takes none at
    // all: a flag's value reaches shell history and the process list.
    if (words.has(name) || secret.has(name)) continue;
    const flag = flagFor(name);
    if (kind === undefined || flag === undefined || taken.has(flag)) continue;
    const option = fieldOption(flag, INPUT_FLAG_HELP.field(name), kind);
    command.addOption(option);
    taken.add(flag);
    fieldFlags.set(name, option.attributeName());
  }
  return fieldFlags;
}

/**
 * Adds to `command` a flag for each of `values` that one can carry, answering the field of each by
 * its option attribute. One whose flag means something else on the command is given in `--data`.
 */
function addValueFlags(
  command: Command,
  values: readonly ValueFlag[]
): Map<string, ValueFlag> {
  const added = new Map<string, ValueFlag>();
  // A shared flag's name is never a field's, on a command that has the flag or on another.
  const taken = new Set([
    ...flagsTaken(command),
    ...Object.values(SHARED_INPUT_FLAGS),
  ]);
  for (const value of values) {
    const { field, kind } = value;
    const own = flagFor(field);
    if (own === undefined) continue;
    const flag = kind === "file" ? `${own}-file` : own;
    if (taken.has(flag)) continue;
    const option =
      kind === "file"
        ? new Option(`${flag} <path>`, INPUT_FLAG_HELP.file(field))
        : fieldOption(flag, INPUT_FLAG_HELP.value(field), kind);
    command.addOption(option);
    taken.add(flag);
    added.set(option.attributeName(), value);
  }
  return added;
}

/**
 * Adds to `command` the flags that carry `operation`'s own input: `--data`, a field flag for each
 * field a flag can carry, and last a flag for each of its `valueFlags`. Called once the command's
 * other flags are declared, so a field never takes a flag one of them answers to. An input with no
 * fields takes no input flags.
 */
export function addInputFlags(
  command: Command,
  operation: Partial<
    Pick<OperationDefinition, "input" | "positional" | "secretInputs">
  > & {
    readonly preset?: Readonly<Record<string, string>>;
    readonly valueFlags?: readonly ValueFlag[];
  }
): void {
  if (operation.input === undefined) return;
  const shape = inputShapeOf(operation.input);
  const positional = addPositionalArguments(
    command,
    operation.positional ?? [],
    fieldDescriptions(operation.input),
    shape
  );
  const noFields =
    shape.kind === "object" && shape.fields.size === 0 && !shape.open;
  if (!noFields) command.option("--data <json>", INPUT_FLAG_HELP.data);
  const secretFields = new Set(
    (operation.secretInputs ?? []).map(each => each.field)
  );
  const fieldFlags =
    shape.kind === "object" && !noFields
      ? addFieldFlags(command, shape, new Set(positional), secretFields)
      : new Map<string, string>();
  const secrets = (operation.secretInputs ?? []).map(each => {
    const flag = secretFlagBase(each.field);
    const option = new Option(
      secretStdinFlag(each.field),
      INPUT_FLAG_HELP.secret(each.field, each.env)
    );
    command.addOption(option);
    // Declared, hidden, only so a value given as `--key=<value>` is refused
    // naming the flag: as an unknown option, the parser would echo it.
    const refused = new Option(`${flag} <value>`).hideHelp();
    command.addOption(refused);
    return {
      ...each,
      attribute: option.attributeName(),
      refused: { flag, attribute: refused.attributeName() },
    };
  });
  inputOfCommand.set(command, {
    shape,
    fieldFlags,
    valueFlags: addValueFlags(command, operation.valueFlags ?? []),
    positional,
    secrets,
    preset: operation.preset ?? {},
  });
}

/** Each field's own description, as the input's JSON Schema publishes it, by its name. */
function fieldDescriptions(input: unknown): ReadonlyMap<string, string> {
  const json = inputJsonSchema(input);
  const properties = isRecord(json?.properties) ? json.properties : {};
  const descriptions = new Map<string, string>();
  for (const [name, field] of Object.entries(properties)) {
    if (isRecord(field) && typeof field.description === "string") {
      descriptions.set(name, field.description);
    }
  }
  return descriptions;
}

/** A field's name as a command's usage shows its word: `siteName` is `<site-name>`. */
function argumentName(field: string): string {
  return field.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`);
}

/**
 * Whether `field` is the last of `fields` and a list in `shape`: it then takes every word left,
 * and may be left out (`nextly commands [words...]`).
 */
function takesTheRest(
  fields: readonly string[],
  field: string,
  shape: InputShape
): boolean {
  return (
    fields.at(-1) === field && shape.kind === "object" && shape.lists.has(field)
  );
}

/**
 * Whether `field` is the last of `fields` and one the input may be given without: it may then be
 * left out (`nextly upgrade [version]`).
 */
function mayBeLeftOut(
  fields: readonly string[],
  field: string,
  shape: InputShape
): boolean {
  return (
    fields.at(-1) === field &&
    shape.kind === "object" &&
    !shape.required.has(field)
  );
}

/** How a command's usage shows the word for `field`: required, optional, or every word left. */
function argumentSpelling(
  fields: readonly string[],
  field: string,
  shape: InputShape
): string {
  const name = argumentName(field);
  if (takesTheRest(fields, field, shape)) return `[${name}...]`;
  return mayBeLeftOut(fields, field, shape) ? `[${name}]` : `<${name}>`;
}

/**
 * Declares each of `fields` as a word `command` takes after its own, in order, each required, with
 * the field's own description where its schema gives one; the last, where the input takes it as a
 * list, takes every word left and may be left out, and otherwise may be left out where the input
 * may be given without it. That each is a text field of the input, or a list of text for the last,
 * is the list's start-up check, made where the list is assembled.
 */
function addPositionalArguments(
  command: Command,
  fields: readonly string[],
  descriptions: ReadonlyMap<string, string>,
  shape: InputShape
): readonly string[] {
  for (const field of fields) {
    command.argument(
      argumentSpelling(fields, field, shape),
      descriptions.get(field) ?? INPUT_FLAG_HELP.field(field)
    );
  }
  return fields;
}

/** The refusal of input given as it can't be taken: exit 1, nothing read. */
function inputRefused(
  command: Command,
  message: string,
  logContext: Record<string, unknown> = {}
): NextlyError {
  return NextlyError.invalidInput({
    message: `${message} Nothing was read or changed.`,
    // The reason the CLI's error shape reads, to say how input is given.
    logContext: {
      reason: "operation-input-flags",
      command: command.name(),
      ...logContext,
    },
  });
}

/** `--data`'s value, read as the JSON object it must be. */
function dataOf(command: Command, text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw inputRefused(
      command,
      `--data is not valid JSON. Give it one JSON value, such as '{"title":"Spring"}'.`
    );
  }
}

/** The refusal of `--data` that is not a JSON object where the input must be one. */
function notAnObject(command: Command): NextlyError {
  return inputRefused(
    command,
    `--data must be one JSON object here, such as '{"title":"Spring"}'.`
  );
}

/** The value of `command`'s option `attribute`, where it was typed on the command line. */
function typed(command: Command, attribute: string): unknown {
  return command.getOptionValueSource(attribute) === "cli"
    ? command.getOptionValue(attribute)
    : undefined;
}

/** What is wrong with a file that can't be read, by the system's code for it. */
const FILE_PROBLEMS: ReadonlyMap<unknown, string> = new Map([
  ["ENOENT", "doesn't exist"],
  ["EISDIR", "is a folder"],
]);

/** The text of the file `path` that `flag` names, without the mark some editors start one with. */
function textOfFile(command: Command, flag: string, path: string): string {
  try {
    return readFileSync(path, "utf8").replace(/^\uFEFF/, "");
  } catch (error) {
    const { code } = error as { code?: unknown };
    throw inputRefused(
      command,
      `${flag} names ${path}, which ${FILE_PROBLEMS.get(code) ?? "can't be read"}. Give the path of a text file.`,
      { file: path }
    );
  }
}

/** The values the flags for a collection's or Single's own fields give, by field. */
function givenValues(
  command: Command,
  recorded: CommandInput | undefined
): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  for (const [attribute, { field, kind }] of recorded?.valueFlags ?? []) {
    const value = typed(command, attribute);
    if (value === undefined) continue;
    values[field] =
      kind === "file"
        ? textOfFile(command, `${flagFor(field)}-file`, String(value))
        : value;
  }
  return values;
}

/**
 * The input's `fields` with the values of `values` beside those `data` gives there, or undefined
 * where no flag gave one. Refused where a field is given both ways.
 */
function withValues(
  command: Command,
  data: Record<string, unknown> | undefined,
  values: Record<string, unknown>
): Record<string, unknown> | undefined {
  const names = Object.keys(values);
  if (names.length === 0) return undefined;
  const { [VALUES_FIELD]: inData = {} } = data ?? {};
  if (!isRecord(inData)) {
    throw inputRefused(
      command,
      `"${VALUES_FIELD}" in --data must be an object of the fields' values, such as '{"fields":{"title":"Spring"}}'.`
    );
  }
  refuseTwice(
    command,
    names.filter(name => Object.hasOwn(inData, name))
  );
  return { [VALUES_FIELD]: { ...inData, ...values } };
}

/** Refuses the fields `twice` that a flag gives and `--data` too. */
function refuseTwice(command: Command, twice: readonly string[]): void {
  if (twice.length === 0) return;
  throw inputRefused(
    command,
    `${twice.map(key => `"${key}"`).join(", ")} ${twice.length === 1 ? "is" : "are"} given both in --data and as a flag. Give each once.`,
    { twice: [...twice] }
  );
}

/** Each shared input flag typed, by the input field it sets. */
function sharedInput(command: Command): Record<string, unknown> {
  const input: Record<string, unknown> = {};
  for (const [field, flag] of Object.entries(SHARED_INPUT_FLAGS)) {
    const option = command.options.find(each => each.long === flag);
    if (option === undefined) continue;
    const value = typed(command, option.attributeName());
    if (value === undefined) continue;
    input[field] =
      field === "fields" && typeof value === "string"
        ? value
            .split(",")
            .map(part => part.trim())
            .filter(part => part.length > 0)
        : value;
  }
  return input;
}

/**
 * The raw input a run of the built command `command` was given: `--data`, each field flag and each
 * shared input flag typed, for the operation's schema to parse. `--data` that is not an object
 * (a string, a list) is the input as it is, for an operation whose schema takes one, where no
 * other input flag is typed; with nothing typed, such an input is no input at all. Refused, as bad input, where `--data` is not JSON, is not an object
 * where the input is one or other flags are typed, names a field the input does not take, or a
 * field is given twice.
 *
 * @throws NextlyError (`INVALID_INPUT`) naming what to change.
 */
export function commandInput(
  command: Command,
  sources: SecretSources = PROCESS_SECRET_SOURCES
): unknown {
  const recorded = inputOfCommand.get(command);
  const dataText = typed(command, "data");
  const data =
    typeof dataText === "string" ? dataOf(command, dataText) : undefined;
  if (isRecord(data)) refuseSecretsInData(command, data, recorded);
  const flagged = {
    ...flaggedInput(command, recorded),
    ...secretInput(command, recorded, sources),
  };
  // Nothing typed, for an input whose schema publishes no object: no input at all, for a schema
  // that may take none.
  if (
    data === undefined &&
    Object.keys(flagged).length === 0 &&
    recorded?.shape.kind !== "object"
  ) {
    return undefined;
  }
  if (data !== undefined && !isRecord(data)) {
    if (recorded?.shape.kind === "object" || Object.keys(flagged).length > 0) {
      throw notAnObject(command);
    }
    return data;
  }
  if (data !== undefined) refuseUntakenFields(command, data, recorded?.shape);
  refuseTwice(
    command,
    Object.keys(flagged).filter(
      key => data !== undefined && Object.hasOwn(data, key)
    )
  );
  return {
    ...data,
    ...flagged,
    ...withValues(command, data, givenValues(command, recorded)),
    // Last, so what the command is of is never what was typed.
    ...recorded?.preset,
  };
}

/**
 * Refuses `data` naming a secret field: a command line's words reach shell history and the
 * process list. Names the field and where to give it, never what was given.
 */
function refuseSecretsInData(
  command: Command,
  data: Record<string, unknown>,
  recorded: CommandInput | undefined
): void {
  const named = (recorded?.secrets ?? []).filter(secret =>
    Object.hasOwn(data, secret.field)
  );
  if (named.length === 0) return;
  throw inputRefused(
    command,
    named
      .map(
        secret =>
          `"${secret.field}" is secret, so it is never taken in --data. Give it on standard input with ${secretStdinFlag(secret.field)}, or set ${secret.env}. If it reached your shell history, replace it.`
      )
      .join(" "),
    { secret: named.map(secret => secret.field) }
  );
}

/**
 * Each secret field, from standard input where its `--<field>-stdin` flag is typed, else from its
 * environment variable where that is set. Standard input loses one trailing line ending, as a
 * piped `echo` adds; nothing else of it is changed, and none of it is ever written anywhere.
 */
function secretInput(
  command: Command,
  recorded: CommandInput | undefined,
  sources: SecretSources
): Record<string, string> {
  const input: Record<string, string> = {};
  // A dry run plans and changes nothing, so it reads no secret and sends
  // none: the field holds a placeholder the plan never needs.
  const dryRun = command.opts<{ dryRun?: boolean }>().dryRun === true;
  for (const secret of recorded?.secrets ?? []) {
    if (typed(command, secret.refused.attribute) !== undefined) {
      throw inputRefused(
        command,
        `"${secret.field}" is secret, so it is never taken as ${secret.refused.flag}. Give it on standard input with ${secret.refused.flag}-stdin, or set ${secret.env}. If it reached your shell history, replace it.`,
        { secret: [secret.field] }
      );
    }
    if (dryRun) {
      input[secret.field] = SECRET_NOT_READ;
      continue;
    }
    if (typed(command, secret.attribute) === true) {
      input[secret.field] = sources.stdin().replace(/\r?\n$/, "");
      continue;
    }
    const fromEnv = sources.env[secret.env];
    if (fromEnv !== undefined && fromEnv !== "") input[secret.field] = fromEnv;
  }
  return input;
}

/** Each shared input flag and field flag typed, by the input field it sets. */
function flaggedInput(
  command: Command,
  recorded: CommandInput | undefined
): Record<string, unknown> {
  const flagged: Record<string, unknown> = sharedInput(command);
  for (const [field, attribute] of recorded?.fieldFlags ?? []) {
    const value = typed(command, attribute);
    if (value !== undefined) flagged[field] = value;
  }
  // The words after the command's own, in the order they were declared.
  recorded?.positional.forEach((field, index) => {
    const word: unknown = command.processedArgs[index];
    if (typeof word === "string") flagged[field] = word;
    // The last field, taken as a list: every word left, where any was typed.
    if (Array.isArray(word) && word.length > 0) flagged[field] = word;
  });
  return flagged;
}

/**
 * Refuses `data` naming a field an input that takes named fields alone does not take. An input
 * whose schema publishes no `additionalProperties` is held to its named fields here: a schema that
 * drops other keys silently (Zod's `z.object`) would otherwise take a mistyped field and ignore it.
 * One that takes other keys says so with `additionalProperties`, as Zod's `z.looseObject` does.
 */
function refuseUntakenFields(
  command: Command,
  data: Record<string, unknown>,
  shape: InputShape | undefined
): void {
  if (shape?.kind !== "object" || shape.open) return;
  const unknown = Object.keys(data).filter(key => !shape.fields.has(key));
  if (unknown.length === 0) return;
  const takes = [...shape.fields.keys()];
  throw inputRefused(
    command,
    `--data names ${unknown.map(key => `"${key}"`).join(", ")}, which this command does not take. It takes: ${takes.length > 0 ? takes.join(", ") : "nothing"}.`,
    { unknown }
  );
}
