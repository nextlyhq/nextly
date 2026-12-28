/**
 * Nextly's tables in the TOML project config of OpenAI's coding agent (named in `tools.ts`): the
 * `[mcp_servers.nextly]` server that runs the project's own `nextly mcp`, and, where the permission
 * rules are written, one `[mcp_servers.nextly.tools.<tool>]` table per risky tool with
 * `approval_mode = "prompt"`, which makes the agent ask before each call of it.
 *
 * Every other table and line of the file stays as it was, byte for byte. In Nextly's server table
 * only `command` and `args` are Nextly's; a key the person added there (an `env`, a timeout) is
 * kept, and a line inside a multi-line string is never read as a key. Only the tables on Nextly's
 * record are Nextly's to change or take out: a tool table the person wrote stays as they wrote
 * it, and a server the person wrote is left alone by a refresh (setup, which the person approves,
 * may take it over, and says so).
 *
 * The file is left alone, and the plan says so, wherever the person wrote Nextly's server some
 * other way TOML allows (an inline table, dotted keys, an array of tables) or with a value on more
 * than one line: editing those safely needs a full TOML reading, which core doesn't carry.
 *
 * The agent reads a project's config only once the person trusts the project.
 *
 * @module cli/agents/mcp-files/toml-servers
 * @experimental
 */
import {
  entryArgs,
  entryText,
  MCP_ENTRY_COMMAND,
  NEXTLY_SERVER,
  previousEntryText,
  type EntryTarget,
} from "./entry";
import type { EditMode, EntryChange, Owned, OwnedEdit } from "./file-edit";
import { compactOwned, writeOrKeep } from "./file-edit";
import {
  isBlankOrComment,
  hasEscapedKey,
  keyLines,
  pathStartsWith,
  readTomlFile,
  stringArrayValue,
  stringValue,
  tomlFileText,
  tomlKey,
  tomlString,
  type TomlFile,
  type TomlTable,
} from "./toml-tables";

/** The key path of Nextly's server table. */
const SERVER_PATH = ["mcp_servers", NEXTLY_SERVER] as const;

/** The key path the tool tables sit under. */
const TOOLS_PATH = [...SERVER_PATH, "tools"] as const;

/** The lists Nextly's record holds for this file. */
export const TOML_SERVERS_LIST = "mcp_servers";
const SERVERS = TOML_SERVERS_LIST;
const TOOLS = "tools";

/** The value Nextly writes for a risky tool, and its line. */
const PROMPT = "prompt";
const PROMPT_LINE = `approval_mode = ${tomlString(PROMPT)}`;

/** Why a file with a key written with escapes is left alone: Nextly matches keys by their text. */
const ESCAPED_KEY =
  "a key in it is written with escapes, which Nextly doesn't read";

/** Why a file whose server Nextly reads some other way is left alone. */
const INLINE_SERVER =
  "Nextly's server is written there as dotted keys or an inline table";

/** What Nextly wants of the file: what its server starts, and the rest below. */
export interface CodexConfigInput extends EntryTarget {
  /** What Nextly owns in the file, from its record. */
  readonly owned: Owned;
  readonly mode: EditMode;
  /**
   * The tools the agent should ask before, by name; undefined leaves every tool table as it is (the
   * permission rules are not being written).
   */
  readonly promptTools?: readonly string[];
}

/** Whether `table` is `[path…]`, exactly, as a plain table. */
function isTable(table: TomlTable, path: readonly string[]): boolean {
  return (
    !table.array &&
    table.path.length === path.length &&
    pathStartsWith(table.path, path)
  );
}

/** The tool a table under `[mcp_servers.nextly.tools]` is for, or undefined for any other table. */
function toolOf(table: TomlTable): string | undefined {
  return isTable(table, [...TOOLS_PATH, table.path[TOOLS_PATH.length] ?? ""])
    ? table.path[TOOLS_PATH.length]
    : undefined;
}

/** `key` as a line may spell it: bare or quoted. */
function spelled(key: string): string {
  return `(?:${key}|"${key}"|'${key}')`;
}

/** A line giving `key` a value or a dotted key under it (`nextly = {…}`, `nextly.command = …`). */
function namesKeyInline(line: string, key: string): boolean {
  return new RegExp(`^\\s*${spelled(key)}\\s*(?:\\.|=)`).test(line);
}

/**
 * `key`'s value in `body`, read with `read`: undefined where the table has no such key, and
 * "unreadable" where its value is not one `read` takes on its line.
 */
function valueOf<T>(
  body: readonly string[],
  key: string,
  read: (value: string) => T | undefined
): T | undefined | "unreadable" {
  const line = keyLines(body).find(found => found?.key === key);
  return line === undefined ? undefined : (read(line.value) ?? "unreadable");
}

/**
 * `body` with the lines of each key in `replace` replaced, lines inside strings untouched. Only
 * `replace`'s own keys count: a key of the person's named like one every object inherits
 * (`constructor`, `toString`, `__proto__`) is theirs, and stays as written.
 */
function replacedKeys(
  body: readonly string[],
  replace: Readonly<Record<string, string>>
): string[] {
  const keys = keyLines(body);
  return body.map((line, i) => {
    const key = keys[i]?.key;
    return key !== undefined && Object.hasOwn(replace, key)
      ? (replace[key] ?? line)
      : line;
  });
}

/** At the top of the file: every server inline, or Nextly's own as dotted keys. */
function inlineAtTop(line: string): boolean {
  const all = new RegExp(`^\\s*${spelled("mcp_servers")}\\s*=`);
  const nextly = new RegExp(
    `^\\s*${spelled("mcp_servers")}\\s*\\.\\s*${spelled(NEXTLY_SERVER)}\\s*(?:\\.|=)`
  );
  return all.test(line) || nextly.test(line);
}

/** Why the tool tables of `table` can't be edited safely, or undefined. */
function toolsUnsafe(table: TomlTable): string | undefined {
  if (
    isTable(table, SERVER_PATH) &&
    table.body.some(line => namesKeyInline(line, "tools"))
  ) {
    return "Nextly's tools are written there as dotted keys or an inline table";
  }
  if (
    isTable(table, TOOLS_PATH) &&
    table.body.some(line => !isBlankOrComment(line))
  ) {
    return "Nextly's tools are written there as keys of one table";
  }
  const tool = toolOf(table);
  return tool !== undefined &&
    valueOf(table.body, "approval_mode", stringValue) === "unreadable"
    ? `the ${tool} tool's approval_mode there is not a one-line string`
    : undefined;
}

/** Why `table` can't be edited safely, or undefined. */
function tableUnsafe(table: TomlTable, rules: boolean): string | undefined {
  if (table.array && pathStartsWith(table.path, ["mcp_servers"])) {
    return "it holds its servers as an array of tables";
  }
  if (
    isTable(table, ["mcp_servers"]) &&
    table.body.some(line => namesKeyInline(line, NEXTLY_SERVER))
  ) {
    return INLINE_SERVER;
  }
  return rules ? toolsUnsafe(table) : undefined;
}

/**
 * Why Nextly can't edit `file` safely, or undefined where it can: its server, or (where the rules
 * are written) its tools, written some other way than as tables of their own. Another server's
 * dotted keys at the top (`mcp_servers.other.command = …`) leave room for Nextly's table.
 */
function unsafeLayout(file: TomlFile, rules: boolean): string | undefined {
  if (file.preamble.some(inlineAtTop)) return INLINE_SERVER;
  for (const table of file.tables) {
    const why = tableUnsafe(table, rules);
    if (why !== undefined) return why;
  }
  return undefined;
}

/** The server table's lines Nextly owns, as it writes them for `target`. */
function serverLines(target: EntryTarget): { command: string; args: string } {
  return {
    command: `command = ${tomlString(MCP_ENTRY_COMMAND)}`,
    args: `args = [${entryArgs(target).map(tomlString).join(", ")}]`,
  };
}

/** What the server table ran before Nextly's edit, as the plan shows it (`previousEntryText`). */
function previousOf(
  command: string | undefined,
  args: readonly string[] | undefined
): string {
  return command === undefined && args === undefined
    ? "nothing"
    : previousEntryText(command ?? "", args ?? []);
}

/**
 * Nextly's server table brought up to date in place: its `command` and `args` lines replaced,
 * a missing one added under the header, every other line kept. Undefined where either holds a
 * value Nextly can't read on its line.
 */
function updatedServerTable(
  table: TomlTable,
  target: EntryTarget
): { body: string[]; changed: boolean; before: string } | undefined {
  const command = valueOf(table.body, "command", stringValue);
  const args = valueOf(table.body, "args", stringArrayValue);
  if (command === "unreadable" || args === "unreadable") return undefined;
  const lines = serverLines(target);
  const missing = [
    ...(command === undefined ? [lines.command] : []),
    ...(args === undefined ? [lines.args] : []),
  ];
  return {
    body: [...missing, ...replacedKeys(table.body, lines)],
    changed:
      command !== MCP_ENTRY_COMMAND ||
      JSON.stringify(args) !== JSON.stringify(entryArgs(target)),
    before: previousOf(command, args),
  };
}

/** A tool table holding only Nextly's prompt, blank lines and comments aside. */
function holdsOnlyPrompt(table: TomlTable): boolean {
  const keys = table.body.filter(line => !isBlankOrComment(line));
  return (
    keys.length === 1 &&
    valueOf(table.body, "approval_mode", stringValue) === PROMPT
  );
}

/** `table`'s body with `approval_mode = "prompt"`, and whether that changed it. */
function promptedBody(table: TomlTable): { body: string[]; changed: boolean } {
  const mode = valueOf(table.body, "approval_mode", stringValue);
  if (mode === undefined) {
    return { body: [PROMPT_LINE, ...table.body], changed: true };
  }
  return {
    body: replacedKeys(table.body, { approval_mode: PROMPT_LINE }),
    changed: mode !== PROMPT,
  };
}

/** What the walk over the file's tables has found so far. */
interface TableWalk {
  readonly input: CodexConfigInput;
  readonly changes: EntryChange[];
  /** The tools whose prompt table Nextly owns once the edit is made. */
  readonly ownedTools: Set<string>;
  /** Every tool that has a table, whoever wrote it. */
  readonly tabled: Set<string>;
  hasServer: boolean;
  ownsServer: boolean;
}

/** Nextly's server table after the edit, or "unreadable". */
function editedServerTable(
  table: TomlTable,
  walk: TableWalk
): TomlTable | "unreadable" {
  walk.hasServer = true;
  const owned = (walk.input.owned[SERVERS] ?? []).includes(NEXTLY_SERVER);
  // A refresh never touches a server the person wrote.
  if (!owned && walk.input.mode === "refresh") return table;
  const updated = updatedServerTable(table, walk.input);
  if (updated === undefined) return "unreadable";
  walk.ownsServer = true;
  if (updated.changed) {
    const takeOver = owned ? "" : ", written by hand: Nextly takes it over";
    walk.changes.push({
      action: "update",
      what: `the "${NEXTLY_SERVER}" server${takeOver}: ${updated.before} → ${entryText(walk.input)}`,
    });
  }
  return { ...table, body: updated.body };
}

/** A tool table after the edit, or undefined where Nextly takes it out. */
function editedToolTable(
  table: TomlTable,
  tool: string,
  walk: TableWalk
): TomlTable | undefined {
  walk.tabled.add(tool);
  const owned = (walk.input.owned[TOOLS] ?? []).includes(tool);
  // A tool table the person wrote stays as they wrote it.
  if (!owned) return table;
  if ((walk.input.promptTools ?? []).includes(tool)) {
    const prompted = promptedBody(table);
    if (prompted.changed) {
      walk.changes.push({ action: "add", what: `ask before the ${tool} tool` });
    }
    walk.ownedTools.add(tool);
    return { ...table, body: prompted.body };
  }
  if (!holdsOnlyPrompt(table)) return table;
  walk.changes.push({
    action: "remove",
    what: `asking before the ${tool} tool: it is no longer risky`,
  });
  return undefined;
}

/** One table after the edit: itself, changed, taken out (undefined), or "unreadable". */
function editedTable(
  table: TomlTable,
  walk: TableWalk
): TomlTable | undefined | "unreadable" {
  if (isTable(table, SERVER_PATH)) return editedServerTable(table, walk);
  const tool = toolOf(table);
  return walk.input.promptTools === undefined || tool === undefined
    ? table
    : editedToolTable(table, tool, walk);
}

/** The tables Nextly adds after the file's own: its server where missing, then each new prompt. */
function appendedTables(walk: TableWalk): TomlTable[] {
  const appended: TomlTable[] = [];
  if (!walk.hasServer) {
    walk.ownsServer = true;
    walk.changes.push({
      action: "add",
      what: `the "${NEXTLY_SERVER}" server: ${entryText(walk.input)}`,
    });
    const lines = serverLines(walk.input);
    appended.push({
      path: [...SERVER_PATH],
      array: false,
      header: `[${SERVER_PATH.map(tomlKey).join(".")}]`,
      body: [lines.command, lines.args],
    });
  }
  for (const tool of walk.input.promptTools ?? []) {
    if (walk.tabled.has(tool)) continue;
    walk.ownedTools.add(tool);
    walk.changes.push({ action: "add", what: `ask before the ${tool} tool` });
    appended.push({
      path: [...TOOLS_PATH, tool],
      array: false,
      header: `[${[...TOOLS_PATH, tool].map(tomlKey).join(".")}]`,
      body: [PROMPT_LINE],
    });
  }
  return appended;
}

/** What Nextly owns in the file once the walk's edit is made. */
function ownedAfter(walk: TableWalk): Owned {
  // Without the rules, the tool tables on the record stay Nextly's, untouched.
  const tools =
    walk.input.promptTools === undefined
      ? (walk.input.owned[TOOLS] ?? [])
      : [...walk.ownedTools];
  return compactOwned({
    [SERVERS]: walk.ownsServer ? [NEXTLY_SERVER] : [],
    [TOOLS]: tools,
  });
}

/**
 * The edit that gives the agent's project config `text` (undefined where there is none) Nextly's
 * server, and, where `input.promptTools` is given, its prompts before the risky tools, with what
 * Nextly owns in the file after it.
 */
export function editCodexConfig(
  text: string | undefined,
  input: CodexConfigInput
): OwnedEdit {
  const file = readTomlFile(text ?? "");
  if (file === undefined) {
    return {
      edit: {
        kind: "unreadable",
        reason: "a table header or a multi-line string in it can't be read",
      },
      owned: input.owned,
    };
  }
  if (hasEscapedKey(file)) {
    return {
      edit: { kind: "unreadable", reason: ESCAPED_KEY },
      owned: input.owned,
    };
  }
  const unsafe = unsafeLayout(file, input.promptTools !== undefined);
  if (unsafe !== undefined) {
    return { edit: { kind: "unreadable", reason: unsafe }, owned: input.owned };
  }
  const walk: TableWalk = {
    input,
    changes: [],
    ownedTools: new Set(),
    tabled: new Set(),
    hasServer: false,
    ownsServer: false,
  };
  const kept: TomlTable[] = [];
  for (const table of file.tables) {
    const edited = editedTable(table, walk);
    if (edited === "unreadable") {
      return {
        edit: {
          kind: "unreadable",
          reason:
            "Nextly's server there has a command or args Nextly can't read on one line",
        },
        owned: input.owned,
      };
    }
    if (edited !== undefined) kept.push(edited);
  }
  const appended = appendedTables(walk);
  return {
    edit: writeOrKeep(
      textWithAppended(file, kept, appended),
      text === undefined,
      walk.changes
    ),
    owned: ownedAfter(walk),
  };
}

/**
 * The file as text: its own lines with Nextly's tables changed in place (`kept`), then the tables
 * Nextly adds, each after one blank line where the line above isn't blank already.
 */
function textWithAppended(
  file: TomlFile,
  kept: readonly TomlTable[],
  appended: readonly TomlTable[]
): string {
  const lines = tomlFileText({ ...file, tables: [...kept] })
    .split(file.eol)
    .slice(0, -1);
  for (const table of appended) {
    const above = lines[lines.length - 1];
    if (above !== undefined && above.trim() !== "") lines.push("");
    lines.push(table.header, ...table.body);
  }
  return lines.length === 0 ? "" : `${lines.join(file.eol)}${file.eol}`;
}

/** Whether the agent's project config `text` holds a server table named `nextly`, whoever wrote it. */
export function codexConfigNamesNextly(text: string | undefined): boolean {
  const file = text === undefined ? undefined : readTomlFile(text);
  return file?.tables.some(table => isTable(table, SERVER_PATH)) === true;
}
