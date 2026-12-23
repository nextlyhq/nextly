/**
 * The plan of `nextly agents setup`: for each chosen coding tool, what becomes of its MCP file and
 * its permission rules file, then the one package to add, then Nextly's record of what it owns.
 * Worked out from the files as they stand, read-only, so the person sees every file and every
 * entry before anything is written; the run then writes exactly this plan (`apply.ts`).
 *
 * Who owns an entry is the record's to say (`record.ts`), never how the entry looks. Setup, whose
 * plan the person approves, adds Nextly's entries and records them, and may take over a `nextly`
 * server the person wrote, saying so. A refresh (`--refresh`, and `nextly upgrade` after it moves
 * the packages) changes only the files on the record, and in them only the entries on it, adding
 * the rules new operations need; a file the record doesn't name is left alone, and the plan says
 * how to take it over. A refresh adds no tool, no file and no package.
 *
 * @module cli/agents-setup/plan
 * @experimental
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import {
  codexConfigNamesNextly,
  editCodexConfig,
} from "../agents/mcp-files/toml-servers";
import type {
  EditMode,
  FileEdit,
  Owned,
  OwnedEdit,
} from "../agents/mcp-files/file-edit";
import {
  editJsonServers,
  jsonServersNameNextly,
} from "../agents/mcp-files/json-servers";
import { MCP_PACKAGE } from "../errors/areas/mcp";

import {
  claudeSettingsLookLikeNextly,
  editClaudeSettings,
} from "./claude-settings";
import { codexRulesHoldNextly, editCodexRules } from "./prefix-rules";
import {
  CURSOR_ALLOWLIST_NOTES,
  cursorPermissionsLookLikeNextly,
  editCursorPermissions,
} from "./cursor-permissions";
import { readRecord, RECORD_FILE, type OwnershipRecord } from "./record";
import type { RuleSets } from "./rule-sets";
import {
  SETUP_TOOLS,
  setupTool,
  type NoRulesTool,
  type SetupTool,
  type SetupToolId,
} from "./tools";

/** One file the plan changes, or leaves alone and says why. */
export interface PlannedFile {
  readonly part: "mcp" | "rules";
  /** The file, from the project folder, with `/` between its parts. */
  readonly file: string;
  readonly edit: FileEdit;
  /** What Nextly owns in the file once the edit is made: what the record says of it after. */
  readonly owned: Owned;
  /** What the person must know about this file, said beside it. */
  readonly notes: readonly string[];
  /** The file's text when the plan read it; undefined where there was no file. */
  readonly read: string | undefined;
}

/** One chosen tool's part of the plan. */
export interface PlannedTool {
  readonly id: SetupToolId;
  readonly label: string;
  /** What showed the tool in use, or that it was named with `--tools`. */
  readonly by: string;
  readonly files: readonly PlannedFile[];
  /** What the person must know about the tool, said under its name. */
  readonly notes: readonly string[];
}

/** The package the MCP files start, and whether the run adds it. */
export interface PackageStep {
  readonly name: string;
  /** The version of `nextly` in the project, which the package must match exactly. */
  readonly version: string;
  /** Whether the project holds the package at that version already. */
  readonly state: "present" | "missing" | "other-version";
  /** The version found, where it is another. */
  readonly found?: string;
  /** The install that adds it, as a person types it. */
  readonly install: string;
}

/** A file a refresh leaves alone, and why. */
export interface SkippedFile {
  readonly file: string;
  readonly why: string;
  /** Whether the run takes it off the record: it is gone. */
  readonly offRecord: boolean;
}

/** Everything the run would do. */
export interface SetupPlan {
  readonly refresh: boolean;
  /** The project's version of `nextly`, which each MCP entry pins. */
  readonly version: string;
  /** Whether the permission rules are part of it (`--no-rules` leaves them out). */
  readonly rules: boolean;
  readonly tools: readonly PlannedTool[];
  /** The tools found that get nothing, and why. */
  readonly noRules: readonly { readonly label: string; readonly why: string }[];
  /** The package step; undefined in a refresh, and where no tool is chosen. */
  readonly package?: PackageStep;
  /** Files a refresh leaves alone, each with why. */
  readonly skipped: readonly SkippedFile[];
  /** The record as the plan read it: the run writes it back with each written file's entries. */
  readonly record: OwnershipRecord;
  /** The record file's text when the plan read it, and why it couldn't be read where it couldn't. */
  readonly recordRead: string | undefined;
  readonly recordProblem?: string;
}

/** What the plan is worked out from. */
export interface PlanInput {
  readonly projectRoot: string;
  /** The project's version of `nextly`, which each MCP entry pins. */
  readonly version: string;
  /** The chosen tools, each with what showed it; ignored in a refresh. */
  readonly tools: readonly { readonly id: SetupToolId; readonly by: string }[];
  readonly noRules: readonly NoRulesTool[];
  readonly rules: boolean;
  readonly refresh: boolean;
  readonly sets: RuleSets;
  /** The package step, worked out by the caller; undefined in a refresh. */
  readonly package?: PackageStep;
}

/** The note under OpenAI's coding agent: it reads nothing of the project until trusted. */
const CODEX_TRUST_NOTE =
  "Codex reads a project's .codex/ only once you trust the project: trust this project to turn these on.";

/** Why a refresh leaves a file the record doesn't name alone. */
const NOT_RECORDED =
  "not set up by Nextly (it isn't on Nextly's record); run `nextly agents setup` to take it over";

/** The project's `file`: its text, absent, or why it couldn't be read (a folder, no access). */
function readFileState(
  projectRoot: string,
  file: string
): { readonly text?: string; readonly problem?: string } {
  const path = join(projectRoot, file);
  if (!existsSync(path)) return {};
  try {
    return { text: readFileSync(path, "utf8") };
  } catch (error) {
    const code =
      typeof error === "object" && error !== null && "code" in error
        ? String(error.code)
        : "it can't be read";
    return { problem: `it can't be read (${code})` };
  }
}

/** The edit of one of `tool`'s files, its part and text given. */
function editOf(
  tool: SetupTool,
  part: "mcp" | "rules",
  text: string | undefined,
  context: {
    readonly input: PlanInput;
    readonly owned: Owned;
    readonly mode: EditMode;
    readonly codexRules: boolean;
  }
): OwnedEdit {
  const { input, owned, mode } = context;
  if (part === "mcp" && tool.id === "codex") {
    return editCodexConfig(text, {
      version: input.version,
      owned,
      mode,
      ...(context.codexRules ? { promptTools: input.sets.riskyTools } : {}),
    });
  }
  if (part === "mcp") {
    return editJsonServers(text, { version: input.version, owned, mode });
  }
  switch (tool.id) {
    case "claude-code":
      return editClaudeSettings(text, input.sets, owned);
    case "cursor":
      return editCursorPermissions(text, input.sets, owned, mode);
    case "codex":
      return editCodexRules(text, input.sets, mode);
  }
}

/** Whether a file the record doesn't name looks like Nextly may have written to it. */
function looksSetUp(
  tool: SetupTool,
  part: "mcp" | "rules",
  text: string
): boolean {
  if (part === "mcp") {
    return tool.id === "codex"
      ? codexConfigNamesNextly(text)
      : jsonServersNameNextly(text);
  }
  switch (tool.id) {
    case "claude-code":
      return claudeSettingsLookLikeNextly(text);
    case "cursor":
      return cursorPermissionsLookLikeNextly(text);
    case "codex":
      return codexRulesHoldNextly(text);
  }
}

/** The file of `tool`'s `part`. */
function fileOf(tool: SetupTool, part: "mcp" | "rules"): string {
  return part === "mcp" ? tool.mcpFile : tool.rulesFile;
}

/** One planned file: its edit, or the reason it is left alone. */
function plannedFile(
  tool: SetupTool,
  part: "mcp" | "rules",
  input: PlanInput,
  record: OwnershipRecord,
  codexRules: boolean
): PlannedFile {
  const file = fileOf(tool, part);
  const state = readFileState(input.projectRoot, file);
  const owned = record[file] ?? {};
  const notes =
    part === "rules" && tool.id === "cursor" ? CURSOR_ALLOWLIST_NOTES : [];
  if (state.problem !== undefined) {
    return {
      part,
      file,
      edit: { kind: "unreadable", reason: state.problem },
      owned,
      notes,
      read: undefined,
    };
  }
  const edited = editOf(tool, part, state.text, {
    input,
    owned,
    mode: input.refresh ? "refresh" : "setup",
    codexRules,
  });
  return {
    part,
    file,
    edit: edited.edit,
    owned: edited.owned,
    notes,
    read: state.text,
  };
}

/** A chosen tool's part of a setup: its MCP file, then its rules where they are part of the run. */
function setupToolPlan(
  tool: SetupTool,
  by: string,
  input: PlanInput,
  record: OwnershipRecord
): PlannedTool {
  const parts: ("mcp" | "rules")[] = input.rules ? ["mcp", "rules"] : ["mcp"];
  return {
    id: tool.id,
    label: tool.label,
    by,
    files: parts.map(part =>
      plannedFile(tool, part, input, record, input.rules)
    ),
    notes: tool.id === "codex" ? [CODEX_TRUST_NOTE] : [],
  };
}

/**
 * A tool's part of a refresh: each of its files on the record, brought up to date; each file the
 * record doesn't name, or that is gone, left alone (said where it looks like Nextly's).
 */
function refreshToolPlan(
  tool: SetupTool,
  input: PlanInput,
  record: OwnershipRecord,
  skipped: SkippedFile[]
): PlannedTool | undefined {
  const files: PlannedFile[] = [];
  // That agent's prompts before risky tools belong to its rules: refreshed only where those are.
  const codexRules = record[tool.rulesFile] !== undefined;
  for (const part of ["mcp", "rules"] as const) {
    const file = fileOf(tool, part);
    const state = readFileState(input.projectRoot, file);
    if (record[file] === undefined) {
      if (state.text !== undefined && looksSetUp(tool, part, state.text)) {
        skipped.push({ file, why: NOT_RECORDED, offRecord: false });
      }
      continue;
    }
    // A refresh never makes a file again: one taken away stays away, and off the record.
    if (state.text === undefined && state.problem === undefined) {
      skipped.push({
        file,
        why: "it is gone; Nextly takes it off its record",
        offRecord: true,
      });
      continue;
    }
    files.push(plannedFile(tool, part, input, record, codexRules));
  }
  if (files.length === 0) return undefined;
  return {
    id: tool.id,
    label: tool.label,
    by: "set up by Nextly",
    files,
    notes: tool.id === "codex" ? [CODEX_TRUST_NOTE] : [],
  };
}

/** The plan for `input`. */
export function planSetup(input: PlanInput): SetupPlan {
  const recordState = readFileState(input.projectRoot, RECORD_FILE);
  const read = readRecord(recordState.text);
  const record = read.kind === "record" ? read.files : {};
  const recordProblem =
    recordState.problem ??
    (read.kind === "unreadable" ? read.reason : undefined);
  const skipped: SkippedFile[] = [];
  const tools = input.refresh
    ? SETUP_TOOLS.flatMap(
        tool => refreshToolPlan(tool, input, record, skipped) ?? []
      )
    : input.tools.map(({ id, by }) =>
        setupToolPlan(setupTool(id), by, input, record)
      );
  return {
    refresh: input.refresh,
    version: input.version,
    rules: input.rules,
    tools,
    noRules: input.refresh
      ? []
      : input.noRules.map(tool => ({ label: tool.label, why: tool.why })),
    ...(input.package === undefined ? {} : { package: input.package }),
    skipped,
    record,
    recordRead: recordState.text,
    ...(recordProblem === undefined ? {} : { recordProblem }),
  };
}

/** Whether the project holds a record of what Nextly set up: a coding tool was set up before. */
export function setUpBefore(projectRoot: string): boolean {
  return existsSync(join(projectRoot, RECORD_FILE));
}

/** The name of the package the MCP files start. */
export const SETUP_PACKAGE = MCP_PACKAGE;

/** Whether the plan changes anything: a file written, or the package added. */
export function planChangesAnything(plan: SetupPlan): boolean {
  return (
    plan.tools.some(tool =>
      tool.files.some(file => file.edit.kind === "write")
    ) ||
    (plan.package !== undefined && plan.package.state !== "present") ||
    // A file gone since the record named it is taken off the record.
    plan.skipped.some(file => file.offRecord)
  );
}
