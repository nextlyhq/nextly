/**
 * The answer to one completion request: the words that may come next on a `nextly` command line,
 * given the words already typed and the one being typed.
 *
 * Read from a tree of commands (`CompletionNode`), which holds nothing but data: each command's
 * name, the other names it answers to, its flags, the fixed values its arguments take, and the
 * commands under it. The command line builds the tree from the program's own declarations
 * (`cli/render/completion-hook.ts`); a later source of commands, such as a project's description of
 * its content commands, adds nodes and argument values to the same tree.
 *
 * Every answer passes `safeCandidate`, and every description `cleanDescription`, before a shell
 * sees it: the answers become words on the user's command line, and a description is shown in
 * their terminal.
 *
 * @module operations/core/discover/completion-answers
 * @experimental
 */
import { isControlCharacter, type CompletionShell } from "./completion-scripts";

/**
 * A flag a command takes: its names (`-c`, `--config`), its help line, whether it takes a value,
 * and the fixed values that value may be, where it has any.
 *
 * A required value (`--cwd <path>`) is always the next word, even one that starts with `-`; an
 * optional one (`--accept-data-loss [targets]`) is the next word only where that word is not a
 * flag itself, as the command line parses it.
 *
 * @experimental
 */
export interface CompletionFlag {
  readonly names: readonly string[];
  readonly summary: string;
  readonly value: "none" | "required" | "optional";
  readonly choices: readonly string[];
}

/**
 * One command in the tree: the root is `nextly` itself, whose flags are the global ones.
 *
 * @experimental
 */
export interface CompletionNode {
  readonly name: string;
  /** The other words it answers to: a group's singular, an old name. */
  readonly aliases: readonly string[];
  /** Left out of help: answered to when typed, never offered. */
  readonly hidden: boolean;
  readonly summary: string;
  readonly flags: readonly CompletionFlag[];
  /** The fixed values of each argument it takes, in order; empty for one that takes any text. */
  readonly argumentValues: readonly (readonly string[])[];
  readonly children: readonly CompletionNode[];
}

/**
 * What a shell asks: the words typed after `nextly`, and the word being typed, which may be empty.
 *
 * @experimental
 */
export interface CompletionRequest {
  readonly words: readonly string[];
  readonly current: string;
}

/**
 * One word that may come next, with the help line a shell may show beside it.
 *
 * @experimental
 */
export interface CompletionAnswer {
  readonly word: string;
  readonly description: string;
}

/**
 * The words a shell may be given: a command word, a flag, or a fixed value, made of letters,
 * digits and `. _ : / = + -` only. Anything else (a space, a quote, a `$`, a backtick, a control
 * character) is never offered, whatever declared it.
 */
const SAFE_WORD = /^-{0,2}[A-Za-z0-9][A-Za-z0-9._:/=+-]*$/;

/** The longest answer, or description, a shell is given. */
const LONGEST_WORD = 100;
const LONGEST_DESCRIPTION = 120;

/** Whether `word` may be offered to a shell (`SAFE_WORD`, at most `LONGEST_WORD` characters). */
function safeCandidate(word: string): boolean {
  return word.length <= LONGEST_WORD && SAFE_WORD.test(word);
}

/**
 * `text` as one short line a terminal shows as it is: each control character (a line break, a
 * tab, an escape that starts a terminal sequence) made a space, runs of spaces made one, and cut
 * to `LONGEST_DESCRIPTION` characters.
 */
function cleanDescription(text: string): string {
  const line = text
    .split("")
    .map(character => (isControlCharacter(character) ? " " : character))
    .join("")
    .replace(/ {2,}/g, " ")
    .trim();
  return line.length <= LONGEST_DESCRIPTION
    ? line
    : `${line.slice(0, LONGEST_DESCRIPTION - 1).trimEnd()}…`;
}

/** The child of `node` that answers to `word`, by name or other name, hidden or not. */
function childAnswering(
  node: CompletionNode,
  word: string
): CompletionNode | undefined {
  return node.children.find(
    child => child.name === word || child.aliases.includes(word)
  );
}

/** The flag one of `path`'s commands declares by `name`, the nearest command first. */
function flagNamed(
  path: readonly CompletionNode[],
  name: string
): CompletionFlag | undefined {
  for (const node of [...path].reverse()) {
    const flag = node.flags.find(each => each.names.includes(name));
    if (flag !== undefined) return flag;
  }
  return undefined;
}

/** Where the typed words lead: the command they name, and what the next word is. */
interface Position {
  readonly path: readonly CompletionNode[];
  /** How many of the command's own arguments are already given. */
  readonly argument: number;
  /** The flag whose value the next word is, where it is one. */
  readonly pendingFlag?: CompletionFlag;
  /** Whether `--` was typed: every word after it is an argument. */
  readonly ended: boolean;
}

/** The command `path` has reached: its last. */
function reached(path: readonly CompletionNode[]): CompletionNode {
  return path[path.length - 1];
}

/** Whether `word` is a flag rather than a value or a command word: `-` and more. */
function isFlagWord(word: string): boolean {
  return word.startsWith("-") && word.length > 1;
}

/**
 * The flag `word` names in `path` where the next word may be its value: one that takes a value
 * and doesn't carry it already (`--mode=dev` does; `--mode dev` takes the next word).
 */
function takesNextWord(
  path: readonly CompletionNode[],
  word: string
): CompletionFlag | undefined {
  if (word.includes("=")) return undefined;
  const flag = flagNamed(path, word);
  return flag !== undefined && flag.value !== "none" ? flag : undefined;
}

/**
 * Whether `word` is the value the flag before it waits for: any word for a required value; for an
 * optional one, a word that isn't a flag itself.
 */
function isAwaitedValue(
  pending: CompletionFlag | undefined,
  word: string
): boolean {
  if (pending === undefined) return false;
  return pending.value === "required" || !isFlagWord(word);
}

/**
 * Where `word` leads from `at`: after `--` every word is an argument; a flag's value is taken by
 * it; a flag that takes a value takes the next word; a word a command answers to moves to that
 * command, while no argument has been given; any other word is an argument.
 */
function step(at: Position, word: string): Position {
  if (at.ended) return { ...at, argument: at.argument + 1 };
  if (isAwaitedValue(at.pendingFlag, word)) {
    return { ...at, pendingFlag: undefined };
  }
  // An optional value not given: the word is read as itself.
  const free: Position = { ...at, pendingFlag: undefined };
  if (word === "--") return { ...free, ended: true };
  if (isFlagWord(word)) {
    return { ...free, pendingFlag: takesNextWord(free.path, word) };
  }
  const child =
    free.argument === 0 ? childAnswering(reached(free.path), word) : undefined;
  return child === undefined
    ? { ...free, argument: free.argument + 1 }
    : { ...free, path: [...free.path, child] };
}

/** Where `words` lead from `root`, a word at a time (`step`). */
function follow(root: CompletionNode, words: readonly string[]): Position {
  return words.reduce(step, { path: [root], argument: 0, ended: false });
}

/** The values of `values` that start with `current`, as answers with no description. */
function valuesFrom(
  values: readonly string[],
  current: string
): CompletionAnswer[] {
  return values
    .filter(value => value.startsWith(current))
    .map(value => ({ word: value, description: "" }));
}

/** The names a flag is offered by: its long ones, else its short one. */
function offeredNames(flag: CompletionFlag): readonly string[] {
  const long = flag.names.filter(name => name.startsWith("--"));
  return long.length > 0 ? long : flag.names;
}

/** For `--mode=d`: the flag's fixed values that start with what follows `=`, each with the flag. */
function flagValueAnswers(
  path: readonly CompletionNode[],
  current: string,
  equals: number
): CompletionAnswer[] {
  const flag = flagNamed(path, current.slice(0, equals));
  const name = current.slice(0, equals + 1);
  return valuesFrom(flag?.choices ?? [], current.slice(equals + 1)).map(
    value => ({
      word: `${name}${value.word}`,
      description: flag?.summary ?? "",
    })
  );
}

/** The flags `path`'s commands take whose names start with `current`, the nearest command first. */
function flagAnswers(
  path: readonly CompletionNode[],
  current: string
): CompletionAnswer[] {
  const equals = current.indexOf("=");
  if (current.startsWith("--") && equals > 0) {
    return flagValueAnswers(path, current, equals);
  }
  return [...path].reverse().flatMap(node =>
    node.flags.flatMap(flag =>
      offeredNames(flag)
        .filter(name => name.startsWith(current))
        .map(name => ({ word: name, description: flag.summary }))
    )
  );
}

/** The commands under `node` whose names start with `current`; else those whose other names do. */
function commandAnswers(
  node: CompletionNode,
  current: string
): CompletionAnswer[] {
  const shown = node.children.filter(child => !child.hidden);
  const named = shown.filter(child => child.name.startsWith(current));
  if (named.length > 0) {
    return named.map(child => ({
      word: child.name,
      description: child.summary,
    }));
  }
  return shown.flatMap(child =>
    child.aliases
      .filter(alias => alias.startsWith(current))
      .map(alias => ({ word: alias, description: child.summary }))
  );
}

/** `answers` once each by word, the first kept, in word order. */
function distinct(answers: readonly CompletionAnswer[]): CompletionAnswer[] {
  const byWord = new Map<string, CompletionAnswer>();
  for (const answer of answers) {
    if (!byWord.has(answer.word)) byWord.set(answer.word, answer);
  }
  return [...byWord.values()].sort((a, b) => a.word.localeCompare(b.word));
}

/**
 * The words that may come next for `request`, in `root`'s tree, best kept to what the command line
 * would accept there:
 *
 * - after a flag that takes a value, that flag's fixed values, or nothing, so the shell completes a
 *   file name;
 * - a word that starts with `-`: the flags of the command typed so far and of each command above
 *   it, the global ones included;
 * - otherwise the commands under the one typed so far (their names, or their other names where no
 *   name matches), and the fixed values of its next argument.
 *
 * Nothing after `--`. Each answer is a `safeCandidate`, with a `cleanDescription`.
 *
 * @experimental
 */
export function completionAnswers(
  root: CompletionNode,
  request: CompletionRequest
): CompletionAnswer[] {
  const position = follow(root, request.words);
  const { path } = position;
  const { current } = request;
  let answers: CompletionAnswer[];
  const pending = position.pendingFlag;
  // A flag typed where an optional value could go is the next flag, not the value.
  if (
    pending !== undefined &&
    (pending.value === "required" || !current.startsWith("-"))
  ) {
    answers = valuesFrom(pending.choices, current);
  } else if (position.ended) {
    answers = [];
  } else if (current.startsWith("-")) {
    answers = flagAnswers(path, current);
  } else {
    const node = reached(path);
    answers = [
      ...(position.argument === 0 ? commandAnswers(node, current) : []),
      ...valuesFrom(node.argumentValues[position.argument] ?? [], current),
    ];
  }
  return distinct(
    answers
      .filter(answer => safeCandidate(answer.word))
      .map(answer => ({
        word: answer.word,
        description: cleanDescription(answer.description),
      }))
  );
}

/**
 * `answers` as the lines a shell's script reads, one per answer: the word alone for bash, which
 * shows no descriptions; the word, a tab and its description for the others, where it has one.
 *
 * @experimental
 */
export function answerLines(
  shell: CompletionShell,
  answers: readonly CompletionAnswer[]
): string[] {
  return answers.map(({ word, description }) =>
    shell === "bash" || description === "" ? word : `${word}\t${description}`
  );
}
