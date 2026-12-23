/**
 * The grammar of the commands the CLI builds from the operation list:
 * `nextly <noun> <verb>`, the few words that stand alone, which group nouns
 * take no plural, the singular each plural group also answers to, and one verb
 * for one kind of action.
 *
 * Command words are as much a contract as the agent tool names derived from
 * them, so one place holds the rule: the tests hold every operation on the list
 * to it, and the program built from the list registers each plural group's
 * singular from it.
 *
 * @module cli/render/names
 * @experimental
 */
import type {
  OperationDefinition,
  OperationSource,
} from "../../operations/definition";
import { COMMAND_VERBS } from "../../operations/tool-names";

/**
 * The verbs that are a whole command on their own (`nextly migrate`,
 * `nextly whoami`, `nextly undo`), and `add`, which stands for `plugins add`.
 */
export const TOP_LEVEL_VERBS: readonly string[] = Object.freeze([
  "migrate",
  "doctor",
  "upgrade",
  "login",
  "logout",
  "seed",
  "mcp",
  "add",
  "whoami",
  "undo",
]);

/**
 * The commands that tell a person or an agent what the CLI can do, and
 * `version`, which prints the CLI's own version as `--version` does.
 */
export const DISCOVERY_COMMANDS: readonly string[] = Object.freeze([
  "commands",
  "info",
  "completion",
  "version",
]);

/** Group nouns that have no plural, so they take no singular alias either. */
export const MASS_NOUNS: readonly string[] = Object.freeze([
  "schema",
  "db",
  "trash",
  "telemetry",
  "media",
  "activity",
  "settings",
  "cache",
  "ai",
  "data",
  "email",
]);

/**
 * Groups kept out of the plural rule by name: `repair` and `setup`, whose
 * second word names what they repair or set up rather than a verb, and
 * `content`, which reaches a collection or Single by its slug.
 */
const EXEMPT_GROUPS: readonly string[] = Object.freeze([
  "repair",
  "setup",
  "content",
]);

/**
 * The groups whose last word is the thing acted on, never a verb:
 * `nextly repair columns`, `nextly setup token`.
 */
const THING_GROUPS: ReadonlySet<string> = new Set(["repair", "setup"]);

/**
 * Core's plural group nouns, each with the singular it also answers to
 * (`nextly agent list` runs `nextly agents list`), or `null` for the one group
 * whose singular means something else. A core group not written here is
 * refused, so a new group cannot ship in the singular, and leaving out its
 * alias is a decision written here rather than an oversight.
 *
 * @internal
 */
export const CORE_GROUP_SINGULARS: Readonly<Record<string, string | null>> =
  Object.freeze({
    agents: "agent",
    // An agent's own requests for keys a person makes on the approval page.
    "api-keys": "api-key",
    approvals: "approval",
    backups: "backup",
    events: "event",
    jobs: "job",
    keys: "key",
    migrations: "migration",
    plugins: "plugin",
    releases: "release",
    roles: "role",
    sites: "site",
    translations: "translation",
    types: "type",
    users: "user",
    // No singular: `nextly version` prints the CLI's version, as `<tool> version`
    // does in every comparable CLI, rather than opening an entry's history.
    versions: null,
    webhooks: "webhook",
    widgets: "widget",
    workflows: "workflow",
  });

const STANDALONE: ReadonlySet<string> = new Set([
  ...TOP_LEVEL_VERBS,
  ...DISCOVERY_COMMANDS,
]);
const VERBS: ReadonlySet<string> = new Set(COMMAND_VERBS);
const UNPLURALED: ReadonlySet<string> = new Set([
  ...MASS_NOUNS,
  ...EXEMPT_GROUPS,
]);

/** The plural each core singular belongs to, to name it in a refusal. */
const PLURAL_OF: ReadonlyMap<string, string> = new Map(
  Object.entries(CORE_GROUP_SINGULARS).flatMap(([plural, singular]) =>
    singular === null ? [] : [[singular, plural] as const]
  )
);

/** Whether `noun` is one of core's plural groups, whether or not it takes a singular. */
function isCorePluralGroup(noun: string): boolean {
  return Object.hasOwn(CORE_GROUP_SINGULARS, noun);
}

/**
 * The singular a group noun also answers to, or undefined for a group that
 * takes none: a mass noun, an exempt group, a plugin's own noun, `versions`,
 * or a word that is not a core group.
 */
export function singularAliasOf(noun: string): string | undefined {
  return isCorePluralGroup(noun)
    ? (CORE_GROUP_SINGULARS[noun] ?? undefined)
    : undefined;
}

/**
 * Whether `word` is one of core's nouns, which no plugin's command may lead with: a word that
 * stands alone, a mass noun, an exempt group, or a core plural group or its singular.
 */
export function isCoreNoun(word: string): boolean {
  return (
    STANDALONE.has(word) ||
    UNPLURALED.has(word) ||
    isCorePluralGroup(word) ||
    PLURAL_OF.has(word)
  );
}

/** Why `noun`, the first of several words, cannot lead a command; or undefined. */
function groupNounProblem(
  noun: string,
  fromPlugin: boolean
): string | undefined {
  if (STANDALONE.has(noun)) {
    return `"${noun}" stands alone as a command, so it cannot lead a group`;
  }
  // A plugin names its own group (CO-23's `seo`) or shares the noun of a
  // collection it defines, neither of which core's table can know.
  if (fromPlugin || UNPLURALED.has(noun) || isCorePluralGroup(noun)) {
    return undefined;
  }
  const plural = PLURAL_OF.get(noun);
  if (plural !== undefined) {
    return `its group noun "${noun}" is the singular of "${plural}"; name the plural group`;
  }
  return `its group noun "${noun}" is neither a mass noun, an exempt group nor a core plural group with its singular`;
}

/**
 * What is wrong with `op`'s command words against the grammar, each problem a
 * line; empty when they follow it. The words' spelling (lower case, hyphens
 * inside a word) is the start-up checks' to judge; this judges their roles:
 * - one word only when it is a top-level verb or a discovery command;
 * - otherwise a group noun first, then any further nouns (`nextly seo
 *   redirects import` is noun, sub-noun, verb), then a verb from the one verb
 *   list, except the `repair` and `setup` groups, whose last word names the
 *   thing acted on.
 */
export function commandNameProblems(
  op: Pick<OperationDefinition, "command" | "source">
): string[] {
  const words = op.command;
  const first = words[0];
  if (first === undefined) return ["it has no command words"];
  if (words.length === 1) {
    return STANDALONE.has(first)
      ? []
      : [
          `"nextly ${first}" is one word, and only the top-level verbs and discovery commands stand alone`,
        ];
  }
  const problems: string[] = [];
  const nounProblem = groupNounProblem(first, op.source.kind === "plugin");
  if (nounProblem !== undefined) problems.push(nounProblem);
  const verb = words[words.length - 1];
  if (!THING_GROUPS.has(first) && verb !== undefined && !VERBS.has(verb)) {
    problems.push(`its verb "${verb}" is not on the verb list`);
  }
  return problems;
}

/** A package name of Nextly's own, as usage data may name a plugin. */
const NEXTLY_PACKAGE = /^@nextlyhq\/[a-z0-9-]{1,60}$/;

/**
 * The name usage data records a run of `op` under, which never carries a
 * name a project chose:
 * - a plugin's command as the plugin's package name where it is one of
 *   Nextly's own (`@nextlyhq/plugin-seo`), and as `plugin command` otherwise,
 *   since the name of a private plugin can identify its owner;
 * - a content command, whose words hold a collection's or Single's slug
 *   (`posts list`, `content posts list`), by its generic shape: `content` and
 *   its verb (`content list`);
 * - any other command by its words (`schema pull`).
 *
 * An operation that does not say where it comes from is read as core's.
 *
 * @experimental
 */
export function usageNameOf(
  op: Pick<OperationDefinition, "command"> &
    Partial<Pick<OperationDefinition, "id">> & {
      readonly source?: OperationSource;
    }
): string {
  if (op.source?.kind === "plugin") {
    return NEXTLY_PACKAGE.test(op.source.name)
      ? op.source.name
      : "plugin command";
  }
  const [group] = op.command;
  const verb = op.command.at(-1);
  // By its ID too: a collection's own command leads with the slug.
  const ofContent =
    group === "content" || op.id?.startsWith("content.") === true;
  if (ofContent && op.command.length > 1 && verb !== undefined) {
    return `content ${verb}`;
  }
  return op.command.join(" ");
}
