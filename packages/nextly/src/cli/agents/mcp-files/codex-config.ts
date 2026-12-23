/**
 * Nextly's tables in Codex's project `.codex/config.toml`: the `[mcp_servers.nextly]` server that
 * runs the project's own `nextly mcp`, and, where the permission rules are written, one
 * `[mcp_servers.nextly.tools.<tool>]` table per risky tool with `approval_mode = "prompt"`, which
 * makes Codex ask before each call of it.
 *
 * Every other table and line of the file stays as it was, byte for byte. In Nextly's server table
 * only `command` and `args` are Nextly's; a key the person added there (an `env`, a timeout) is
 * kept. A tool table is Nextly's to remove only when it holds nothing but the prompt Nextly writes,
 * for a tool Nextly's operations name that is no longer risky.
 *
 * The file is left alone, and the plan says so, wherever the person wrote Nextly's server some
 * other way TOML allows (an inline table, dotted keys, an array of tables) or with a value on more
 * than one line: editing those safely needs a full TOML reading, which core doesn't carry.
 *
 * Codex reads a project's `.codex/` only once the person trusts the project.
 *
 * @module cli/agents/mcp-files/codex-config
 * @experimental
 */
import {
  MCP_ENTRY_ARGS,
  MCP_ENTRY_COMMAND,
  MCP_ENTRY_TEXT,
  NEXTLY_SERVER,
} from "./entry";
import type { EntryChange, FileEdit } from "./file-edit";
import { writeOrKeep } from "./file-edit";
import {
  isBlankOrComment,
  keyLine,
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

/** The value Nextly writes for a risky tool. */
const PROMPT = "prompt";

/** The prompt's line. */
const PROMPT_LINE = `approval_mode = ${tomlString(PROMPT)}`;

/** The server table's lines Nextly owns, as it writes them. */
const COMMAND_LINE = `command = ${tomlString(MCP_ENTRY_COMMAND)}`;
const ARGS_LINE = `args = [${MCP_ENTRY_ARGS.map(tomlString).join(", ")}]`;

/** Why a file whose server Nextly reads some other way is left alone. */
const INLINE_SERVER =
  "Nextly's server is written there as dotted keys or an inline table";

/** What Nextly wants of the file beside its server entry. */
export interface CodexConfigWanted {
  /**
   * The tools Codex should ask before, by name; undefined leaves every tool table as it is (the
   * permission rules are not being written).
   */
  readonly promptTools?: readonly string[];
  /** Every tool name Nextly's operations give, risky or not. */
  readonly knownTools?: ReadonlySet<string>;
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
  const line = body.map(keyLine).find(found => found?.key === key);
  return line === undefined ? undefined : (read(line.value) ?? "unreadable");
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

/**
 * Nextly's server table brought up to date in place: its `command` and `args` lines replaced,
 * a missing one added under the header, every other line kept. Undefined where either holds a
 * value Nextly can't read on its line.
 */
function updatedServerTable(
  table: TomlTable
): { body: string[]; changed: boolean; before: string } | undefined {
  const command = valueOf(table.body, "command", stringValue);
  const args = valueOf(table.body, "args", stringArrayValue);
  if (command === "unreadable" || args === "unreadable") return undefined;
  const body = table.body.map(line => {
    const key = keyLine(line)?.key;
    if (key === "command") return COMMAND_LINE;
    return key === "args" ? ARGS_LINE : line;
  });
  const missing = [
    ...(command === undefined ? [COMMAND_LINE] : []),
    ...(args === undefined ? [ARGS_LINE] : []),
  ];
  return {
    body: [...missing, ...body],
    changed:
      command !== MCP_ENTRY_COMMAND ||
      JSON.stringify(args) !== JSON.stringify(MCP_ENTRY_ARGS),
    before: [command ?? "", ...(args ?? [])].join(" ").trim() || "nothing",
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
  const body = table.body.map(line =>
    keyLine(line)?.key === "approval_mode" ? PROMPT_LINE : line
  );
  return { body, changed: mode !== PROMPT };
}

/** What the walk over the file's tables has found so far. */
interface TableWalk {
  readonly wanted: CodexConfigWanted;
  readonly changes: EntryChange[];
  readonly prompted: Set<string>;
  hasServer: boolean;
}

/** Nextly's server table after the edit, or "unreadable". */
function editedServerTable(
  table: TomlTable,
  walk: TableWalk
): TomlTable | "unreadable" {
  const updated = updatedServerTable(table);
  if (updated === undefined) return "unreadable";
  walk.hasServer = true;
  if (updated.changed) {
    walk.changes.push({
      action: "update",
      what: `the "${NEXTLY_SERVER}" server: ${updated.before} → ${MCP_ENTRY_TEXT}`,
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
  if ((walk.wanted.promptTools ?? []).includes(tool)) {
    const prompted = promptedBody(table);
    if (prompted.changed) {
      walk.changes.push({ action: "add", what: `ask before the ${tool} tool` });
    }
    walk.prompted.add(tool);
    return { ...table, body: prompted.body };
  }
  if (walk.wanted.knownTools?.has(tool) === true && holdsOnlyPrompt(table)) {
    walk.changes.push({
      action: "remove",
      what: `asking before the ${tool} tool: it is no longer risky`,
    });
    return undefined;
  }
  return table;
}

/** One table after the edit: itself, changed, taken out (undefined), or "unreadable". */
function editedTable(
  table: TomlTable,
  walk: TableWalk
): TomlTable | undefined | "unreadable" {
  if (isTable(table, SERVER_PATH)) return editedServerTable(table, walk);
  const tool = toolOf(table);
  return walk.wanted.promptTools === undefined || tool === undefined
    ? table
    : editedToolTable(table, tool, walk);
}

/** The tables Nextly adds after the file's own: its server where missing, then each new prompt. */
function appendedTables(walk: TableWalk): TomlTable[] {
  const appended: TomlTable[] = [];
  if (!walk.hasServer) {
    walk.changes.push({
      action: "add",
      what: `the "${NEXTLY_SERVER}" server: ${MCP_ENTRY_TEXT}`,
    });
    appended.push({
      path: [...SERVER_PATH],
      array: false,
      header: `[${SERVER_PATH.map(tomlKey).join(".")}]`,
      body: [COMMAND_LINE, ARGS_LINE],
    });
  }
  for (const tool of walk.wanted.promptTools ?? []) {
    if (walk.prompted.has(tool)) continue;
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

/**
 * The edit that gives Codex's project config `text` (undefined where there is none) Nextly's
 * server, and, where `wanted.promptTools` is given, its prompts before the risky tools.
 */
export function editCodexConfig(
  text: string | undefined,
  wanted: CodexConfigWanted = {}
): FileEdit {
  const file = readTomlFile(text ?? "");
  if (file === undefined) {
    return {
      kind: "unreadable",
      reason: "a table header or a multi-line string in it can't be read",
    };
  }
  const unsafe = unsafeLayout(file, wanted.promptTools !== undefined);
  if (unsafe !== undefined) return { kind: "unreadable", reason: unsafe };
  const walk: TableWalk = {
    wanted,
    changes: [],
    prompted: new Set(),
    hasServer: false,
  };
  const kept: TomlTable[] = [];
  for (const table of file.tables) {
    const edited = editedTable(table, walk);
    if (edited === "unreadable") {
      return {
        kind: "unreadable",
        reason:
          "Nextly's server there has a command or args Nextly can't read on one line",
      };
    }
    if (edited !== undefined) kept.push(edited);
  }
  const appended = appendedTables(walk);
  return writeOrKeep(
    textWithAppended(file, kept, appended),
    text === undefined,
    walk.changes
  );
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

/** Whether Codex's project config `text` holds Nextly's server table: it was set up here before. */
export function codexConfigHoldsNextly(text: string | undefined): boolean {
  const file = text === undefined ? undefined : readTomlFile(text);
  return file?.tables.some(table => isTable(table, SERVER_PATH)) === true;
}
