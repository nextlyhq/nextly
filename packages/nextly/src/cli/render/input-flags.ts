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
 * A field the schema marks as an argument (`ARGUMENT_KEYWORD` in its JSON Schema, which Zod's
 * `.meta()` publishes) is typed as a word after the command instead, in the order the schema
 * names its fields: `<id>` where the field is required, `[id]` where it is not. A field whose
 * value is a yes/no or a string (`--accept-data-loss [targets]`) takes its flag alone for yes, or
 * a value.
 *
 * A command whose input schema publishes no fields takes none of this: given anyway, a flag would
 * be refused as unknown rather than taken and ignored. One whose schema publishes nothing to read
 * its fields from takes `--data` alone, its keys left for the schema to judge.
 *
 * @module cli/render/input-flags
 * @experimental
 */
import { InvalidArgumentError, Option, type Command } from "commander";

import { NextlyError } from "../../errors/nextly-error";
import type { OperationDefinition } from "../../operations/definition";

/** The help line of `--data`, and of each field flag, by its field. */
export const INPUT_FLAG_HELP = Object.freeze({
  data: "The input, as JSON: an object of its fields",
  field: (name: string): string => `Set "${name}" in the input`,
});

/**
 * The kinds of value a field flag takes: `switch-or-string` is a flag that may be given alone, for
 * yes, or with a value.
 */
type FieldKind = "string" | "number" | "boolean" | "switch-or-string";

/**
 * The JSON Schema keyword that marks a field as an argument, typed as a word after the command
 * rather than as a flag: set with Zod's `.meta({ [ARGUMENT_KEYWORD]: true })`. A vendor keyword,
 * which JSON Schema readers that do not know it pass over.
 *
 * @experimental
 */
export const ARGUMENT_KEYWORD = "x-nextly-argument";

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
      /** Each field's own help line, where its schema describes it. */
      readonly help: ReadonlyMap<string, string>;
      readonly open: boolean;
      /** The fields typed as words after the command, in order, and whether each is required. */
      readonly arguments: readonly { name: string; required: boolean }[];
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
  "--help",
  "--version",
]);

/** What the builder recorded of each command's input flags. */
interface CommandInput {
  readonly shape: InputShape;
  /** Each field flag's option attribute, by the field it sets. */
  readonly fieldFlags: ReadonlyMap<string, string>;
  /** The fields its arguments set, in the order they are typed. */
  readonly argumentFields: readonly string[];
}

const inputOfCommand = new WeakMap<Command, CommandInput>();

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The input schema's JSON Schema, as a schema that implements Standard JSON Schema publishes it
 * (`~standard.jsonSchema.input`); undefined where it publishes none, or fails to.
 */
function inputJsonSchema(schema: unknown): Record<string, unknown> | undefined {
  try {
    const standard: unknown = isRecord(schema)
      ? schema["~standard"]
      : undefined;
    const converter: unknown = isRecord(standard)
      ? standard.jsonSchema
      : undefined;
    if (!isRecord(converter) || typeof converter.input !== "function") {
      return undefined;
    }
    const published: unknown = Reflect.apply(converter.input, converter, [
      { target: "draft-2020-12" },
    ]);
    return isRecord(published) ? published : undefined;
  } catch {
    // A schema that can't say its shape is judged by its own parse alone.
    return undefined;
  }
}

/** Whether a field's JSON Schema `type` is a yes/no or a string, and nothing else. */
function isSwitchOrString(type: unknown): boolean {
  return (
    Array.isArray(type) &&
    type.length === 2 &&
    type.includes("boolean") &&
    type.includes("string")
  );
}

/** The kind of value a field flag for `field` takes, or undefined where no flag carries it. */
function fieldKind(field: unknown): FieldKind | undefined {
  if (!isRecord(field)) return undefined;
  if (isSwitchOrString(field.type)) return "switch-or-string";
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

/** What `operation`'s input schema says of its shape. */
function inputShapeOf(input: unknown): InputShape {
  const json = inputJsonSchema(input);
  if (json === undefined || json.type !== "object") return { kind: "unknown" };
  const properties = isRecord(json.properties) ? json.properties : {};
  const fields = new Map<string, FieldKind | undefined>();
  const help = new Map<string, string>();
  for (const [name, field] of Object.entries(properties)) {
    fields.set(name, fieldKind(field));
    if (isRecord(field) && typeof field.description === "string") {
      help.set(name, field.description);
    }
  }
  const extra = json.additionalProperties;
  const required = Array.isArray(json.required) ? json.required : [];
  return {
    kind: "object",
    fields,
    help,
    open: extra !== undefined && extra !== false,
    arguments: Object.entries(properties)
      .filter(
        ([, field]) =>
          isRecord(field) &&
          field[ARGUMENT_KEYWORD] === true &&
          fieldKind(field) === "string"
      )
      .map(([name]) => ({ name, required: required.includes(name) })),
  };
}

/**
 * The flag for the field `name`: its words in lower case with hyphens (`postId` is `--post-id`),
 * or undefined for a name a flag can't spell back to it, given through `--data` instead.
 */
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

/**
 * The option for the field `name`'s flag, typed as its kind of value, with the field's own help
 * line where its schema describes it.
 */
function fieldOption(
  flag: string,
  name: string,
  kind: FieldKind,
  described: string | undefined
): Option {
  const help = described ?? INPUT_FLAG_HELP.field(name);
  if (kind === "boolean") return new Option(flag, help);
  if (kind === "switch-or-string") return new Option(`${flag} [value]`, help);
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
  shape: Extract<InputShape, { kind: "object" }>
): Map<string, string> {
  const fieldFlags = new Map<string, string>();
  const taken = flagsTaken(command);
  const typedAsWords = new Set(shape.arguments.map(each => each.name));
  for (const [name, kind] of shape.fields) {
    // An argument is typed as a word, not a flag.
    if (typedAsWords.has(name)) continue;
    const flag = flagFor(name);
    if (kind === undefined || flag === undefined || taken.has(flag)) continue;
    const option = fieldOption(flag, name, kind, shape.help.get(name));
    command.addOption(option);
    taken.add(flag);
    fieldFlags.set(name, option.attributeName());
  }
  return fieldFlags;
}

/**
 * Adds to `command` the flags that carry `operation`'s own input: `--data`, and a field flag for
 * each field a flag can carry. Called once the command's other flags are declared, so a field
 * never takes a flag one of them answers to. An input with no fields takes no input flags.
 */
export function addInputFlags(
  command: Command,
  operation: Partial<Pick<OperationDefinition, "input">>
): void {
  if (operation.input === undefined) return;
  const shape = inputShapeOf(operation.input);
  const noFields =
    shape.kind === "object" && shape.fields.size === 0 && !shape.open;
  if (!noFields) command.option("--data <json>", INPUT_FLAG_HELP.data);
  const fieldFlags =
    shape.kind === "object" && !noFields
      ? addFieldFlags(command, shape)
      : new Map<string, string>();
  const argumentFields = shape.kind === "object" ? shape.arguments : [];
  for (const { name, required } of argumentFields) {
    const word = name.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`);
    command.argument(
      required ? `<${word}>` : `[${word}]`,
      INPUT_FLAG_HELP.field(name)
    );
  }
  inputOfCommand.set(command, {
    shape,
    fieldFlags,
    argumentFields: argumentFields.map(each => each.name),
  });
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
export function commandInput(command: Command): unknown {
  const recorded = inputOfCommand.get(command);
  const dataText = typed(command, "data");
  const data =
    typeof dataText === "string" ? dataOf(command, dataText) : undefined;
  const flagged = flaggedInput(command, recorded);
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
  const twice = Object.keys(flagged).filter(
    key => data !== undefined && Object.hasOwn(data, key)
  );
  if (twice.length > 0) {
    throw inputRefused(
      command,
      `${twice.map(key => `"${key}"`).join(", ")} ${twice.length === 1 ? "is" : "are"} given both in --data and as a flag. Give each once.`,
      { twice }
    );
  }
  return { ...data, ...flagged };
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
  // Each argument typed, as Commander read it, in the order the fields are typed.
  recorded?.argumentFields.forEach((field, at) => {
    const value: unknown = command.processedArgs[at];
    if (value !== undefined) flagged[field] = value;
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
