/**
 * Every command a project offers, read once for the discovery commands: `nextly commands` lists
 * it, finds one command in it or searches it, and the bare `nextly` shows its groups. One
 * reading, so the listing, the overview and the document can't disagree.
 *
 * The commands come from three places, each read where it is declared and nothing started: core's
 * operations, with each collection's and Single's own form of the content ones
 * (`../content/views`), the operations of the project's plugins (from their declarations, with the
 * project's configuration loaded and no database opened), and the commands the program still
 * registers by hand (`cli/render/program-commands`). Outside a project, core's alone.
 *
 * @module operations/core/discover/catalogue
 * @experimental
 */
import { relative } from "node:path";

import type {
  GroupAlias,
  HandCommand,
} from "../../../cli/render/program-commands";
import { getCoreVersion } from "../../../plugins/core-version";
import type { PluginDefinition } from "../../../plugins/plugin-context";
import { findConfigFile } from "../../../shared/lib/config-file";
import type { ListedOperation } from "../../list";
import type { ContentEntity, ContentView } from "../content/views";

import {
  COMMANDS_DOCUMENT_SCHEMA,
  handEntry,
  operationEntry,
  type CommandEntry,
  type CommandsDocument,
} from "./document";

/** What the document says outside a project, where only core's commands are listed. */
const OUTSIDE_PROJECT_NOTE =
  "No Nextly project here (no nextly.config.ts found), so only core's commands are listed. Content and plugin commands appear inside a project.";

/** The three sections a listing shows, in order: content from the schema, core, the plugins. */
type Section = "content" | "core" | "plugin";

/** Which section `entry` belongs to: a plugin's, content (it reads or writes content), or core. */
function sectionOf(entry: CommandEntry): Section {
  if (entry.source.kind === "plugin") return "plugin";
  return entry.kind === "operation" && entry.content !== null
    ? "content"
    : "core";
}

const SECTION_ORDER: Readonly<Record<Section, number>> = {
  content: 0,
  core: 1,
  plugin: 2,
};

/** The plugin `entry` comes from, or "" for core's. */
function pluginOf(entry: CommandEntry): string {
  return entry.source.kind === "plugin" ? entry.source.name : "";
}

/** The order a listing shows entries in: by section, then plugin, then words. */
function compareEntries(a: CommandEntry, b: CommandEntry): number {
  return (
    SECTION_ORDER[sectionOf(a)] - SECTION_ORDER[sectionOf(b)] ||
    pluginOf(a).localeCompare(pluginOf(b)) ||
    a.command.join(" ").localeCompare(b.command.join(" "))
  );
}

/** What a commands document is made from. */
export interface CatalogueSources {
  readonly version: string;
  readonly scope: CommandsDocument["scope"];
  /** The assembled list: core's operations, then each plugin's. */
  readonly operations: readonly ListedOperation[];
  /** The commands still registered by hand. */
  readonly hand: readonly HandCommand[];
}

/** Whether the command line reaches `op`: through any door but a chat app's. */
function onCommandLine(op: ListedOperation): boolean {
  return op.doors.some(door => door !== "chat");
}

/**
 * The commands document of `sources`: each operation the command line reaches and each command
 * registered by hand, content first, then core, then each plugin's, each by its words.
 *
 * @experimental
 */
export function catalogueDocument(sources: CatalogueSources): CommandsDocument {
  const commands = [
    ...sources.operations.filter(onCommandLine).map(operationEntry),
    ...sources.hand.map(handEntry),
  ].sort(compareEntries);
  return {
    schema: COMMANDS_DOCUMENT_SCHEMA,
    nextly: { version: sources.version },
    scope: sources.scope,
    commands,
    notes:
      sources.scope.kind === "outside-project" ? [OUTSIDE_PROJECT_NOTE] : [],
  };
}

/**
 * One group a listing shows: the word `nextly` answers to first, its help line where it has one,
 * and the words of each command under it.
 *
 * @experimental
 */
export interface CommandGroup {
  readonly section: Section;
  /** The plugin it comes from, for a plugin's group. */
  readonly plugin?: string;
  readonly word: string;
  readonly summary: string | undefined;
  readonly commands: readonly (readonly string[])[];
}

/**
 * The groups of `document`, in its order: one per first word, with the help line `topLevel`
 * gives that word, or the one command's summary where the group is that command alone.
 *
 * @experimental
 */
export function commandGroups(
  document: CommandsDocument,
  topLevel: ReadonlyMap<string, string> = new Map()
): CommandGroup[] {
  const groups = new Map<
    string,
    { section: Section; plugin?: string; commands: CommandEntry[] }
  >();
  for (const entry of document.commands) {
    const [word] = entry.command;
    const held = groups.get(word);
    if (held !== undefined) {
      held.commands.push(entry);
      continue;
    }
    groups.set(word, {
      section: sectionOf(entry),
      ...(entry.source.kind === "plugin" ? { plugin: entry.source.name } : {}),
      commands: [entry],
    });
  }
  return [...groups].map(([word, group]) => {
    const alone =
      group.commands.length === 1 && group.commands[0].command.length === 1
        ? group.commands[0].summary
        : undefined;
    const described = topLevel.get(word);
    return {
      section: group.section,
      ...(group.plugin === undefined ? {} : { plugin: group.plugin }),
      word,
      summary: described === undefined || described === "" ? alone : described,
      commands: group.commands.map(entry => entry.command),
    };
  });
}

/**
 * The facts the discovery commands read of a project's configuration: its file, its plugins,
 * its collections and Singles counted.
 *
 * @experimental
 */
export interface ProjectConfigFacts {
  /** The configuration file, relative to the project folder. */
  readonly file: string;
  readonly plugins: readonly { name: string; enabled: boolean }[];
  readonly collections: number;
  readonly singles: number;
}

/** A project's configuration as the discovery commands and the program read it. */
interface LoadedProject {
  readonly facts: ProjectConfigFacts;
  readonly plugins: readonly PluginDefinition[];
  /** Its collections and Singles, each with its own content commands. */
  readonly entities: readonly ContentEntity[];
}

/**
 * The configuration of the project in `folder`, where it has one: loaded as every command loads
 * it, which opens no database and writes nothing, with its plugins' declarations. Undefined
 * outside a project. `configPath` is the file the run named (`--config`), read against `folder`,
 * in place of the one the folder's search finds; a named file that isn't there is refused.
 *
 * `builderDefinitions: "refuse"` refuses a problem in the Builder's definitions too, as a command
 * that works on the site's data does. The loader then answers that command, later in the same
 * run, with this load, so the project's code runs once.
 *
 * @experimental
 */
export async function loadProjectConfig(
  folder: string,
  configPath?: string,
  { builderDefinitions }: { builderDefinitions?: "refuse" } = {}
): Promise<LoadedProject | undefined> {
  const found = configPath ?? findConfigFile(folder);
  if (found === undefined) return undefined;
  const [{ loadConfig }, { contentEntities }] = await Promise.all([
    import("../../../cli/utils/config-loader"),
    import("../content/views"),
  ]);
  const loaded = await loadConfig({
    cwd: folder,
    configPath: found,
    ...(builderDefinitions === undefined ? {} : { builderDefinitions }),
  });
  const plugins = loaded.config.plugins ?? [];
  const file = loaded.configPath ?? found;
  return {
    facts: {
      file: relative(folder, file) || file,
      plugins: plugins.map(plugin => ({
        name: plugin.name,
        enabled: plugin.enabled !== false,
      })),
      collections: loaded.config.collections.length,
      singles: loaded.config.singles.length,
    },
    plugins,
    entities: contentEntities(loaded.config),
  };
}

/**
 * The commands `project` adds to core's: its plugins' operations, on the one checked list with
 * core's, and each collection's and Single's own form of the content ones. A word that leads one
 * of core's commands or a plugin's is no collection's own.
 *
 * @throws NextlyError when the list's start-up checks refuse the plugins' operations.
 * @experimental
 */
export async function projectOperations(
  project: Pick<LoadedProject, "plugins" | "entities">
): Promise<{
  readonly operations: readonly ListedOperation[];
  readonly views: readonly ContentView[];
}> {
  const [
    { CORE_OPERATIONS },
    { assembleOperationList },
    { pluginOperationSources },
    { contentViews },
    { takenNouns },
  ] = await Promise.all([
    import("../index"),
    import("../../list"),
    import("../../../plugins/plugin-operations"),
    import("../content/views"),
    import("../content/taken-nouns"),
  ]);
  const plugins = pluginOperationSources(project.plugins);
  const list = await assembleOperationList({ core: CORE_OPERATIONS, plugins });
  // Once the list is refused or made: the views read the plugins' words as it checked them.
  const views = contentViews(
    project.entities,
    CORE_OPERATIONS,
    takenNouns(CORE_OPERATIONS, plugins)
  );
  return { operations: list.operations, views };
}

/** A collection's own command as the listing holds it: its facts, without its code. */
function listedView(view: ContentView): ListedOperation {
  const { plan: _plan, run: _run, ...facts } = view;
  return { ...facts, chatExposed: view.chatExposed === true };
}

/** What the discovery commands read of the folder they run in. */
export interface ProjectCatalogue {
  readonly document: CommandsDocument;
  /** The help line of each word `nextly` answers to first. */
  readonly topLevel: ReadonlyMap<string, string>;
  /** Each word a group also answers to, as the program declares it. */
  readonly groupAliases: readonly GroupAlias[];
  /** The project's configuration, inside a project. */
  readonly config?: ProjectConfigFacts;
}

/**
 * Every command the project in `folder` offers, and its configuration's facts: core's operations,
 * the plugins' from their declarations, and the commands registered by hand. Loads the project's
 * configuration where there is one and opens no database; outside a project, core's alone.
 *
 * @throws NextlyError when the configuration can't be loaded, or the plugins' operations are
 *   refused by the list's start-up checks.
 * @experimental
 */
export async function projectCatalogue(
  folder: string,
  configPath?: string
): Promise<ProjectCatalogue> {
  // Loaded when asked: core's operations hold this module, and the list's checks are heavy.
  const [
    { CORE_OPERATIONS },
    { assembleOperationList },
    programModule,
    project,
  ] = await Promise.all([
    import("../index"),
    import("../../list"),
    import("../../../cli/render/program-commands"),
    loadProjectConfig(folder, configPath),
  ]);
  const program = programModule.programCommands();
  const hand = program?.hand ?? [];
  const topLevel = program?.topLevel ?? new Map<string, string>();
  const groupAliases = program?.groupAliases ?? [];
  const version = getCoreVersion();
  if (project === undefined) {
    const list = await assembleOperationList({ core: CORE_OPERATIONS });
    return {
      document: catalogueDocument({
        version,
        scope: { kind: "outside-project", folder },
        operations: list.operations,
        hand,
      }),
      topLevel,
      groupAliases,
    };
  }
  const { operations, views } = await projectOperations(project);
  return {
    document: catalogueDocument({
      version,
      scope: { kind: "project", folder, config: project.facts.file },
      operations: [...operations, ...views.map(listedView)],
      hand,
    }),
    topLevel,
    groupAliases,
    config: project.facts,
  };
}
