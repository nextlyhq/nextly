/**
 * The completion scripts `nextly completion <shell>` prints, one per shell, each with the line that
 * installs it.
 *
 * A script holds no command words of its own. On each Tab press it asks the `nextly` that printed
 * it, at the absolute path written into the script, for the words that may come next
 * (`nextly __complete`, answered in `cli/render/completion-hook.ts`), so the answers always come
 * from that program's own declarations. The path is fixed when the script is printed, so a Tab
 * press never looks `nextly` up from the folder it is pressed in, and never runs a project's own
 * copy of it.
 *
 * A script runs on the user's machine, so each one treats the answers as plain words: it hands
 * them to the shell's completion list (`COMPREPLY`, `compadd`, fish's `complete -a`, PowerShell's
 * `CompletionResult`) and never evaluates or runs them. Every word written into a script is quoted
 * for its shell (`quoteForShell`).
 *
 * The bash script keeps to what bash 3.2 has (macOS's bash): no `mapfile`, no associative arrays.
 * It splits the line into words itself, as the shell would and without evaluating any of it, so a
 * quoted or escaped value (`--cwd "/tmp/my project"`) stays one word. bash replaces only the part
 * of a word after its last unquoted `:` or `=` (both in its default `COMP_WORDBREAKS`), or after
 * an unclosed quote, inside which it splits nothing; the splitter finds that part as readline
 * does and each answer is cut to it, which keeps `migrate:status`, `--mode=production` and
 * `"migrate:status"` whole. The other shells hand the script their own parsed words.
 *
 * @module operations/core/discover/completion-scripts
 * @experimental
 */
import { NextlyError } from "../../../errors/nextly-error";

/**
 * The shells `nextly completion` prints a script for.
 *
 * @experimental
 */
export const COMPLETION_SHELLS = Object.freeze([
  "bash",
  "zsh",
  "fish",
  "powershell",
] as const);

/**
 * A shell `nextly completion` prints a script for.
 *
 * @experimental
 */
export type CompletionShell = (typeof COMPLETION_SHELLS)[number];

/**
 * Whether `value` names a shell `nextly completion` prints a script for.
 *
 * @experimental
 */
export function isCompletionShell(value: unknown): value is CompletionShell {
  return (COMPLETION_SHELLS as readonly unknown[]).includes(value);
}

/**
 * The word a script sends as its first argument, to ask for completions rather than run a
 * command. No command's words can start with `_`, so it can never name one.
 *
 * @experimental
 */
export const COMPLETION_REQUEST = "__complete";

/**
 * Whether `character` is a control character (C0, DEL or C1): a line break, a tab, the escape that
 * starts a terminal sequence. None can be written into a script line or shown in a terminal as it
 * is.
 *
 * @experimental
 */
export function isControlCharacter(character: string): boolean {
  const code = character.codePointAt(0) ?? 0;
  return code <= 0x1f || (code >= 0x7f && code <= 0x9f);
}

/**
 * `value` quoted as one literal word for `shell`, so the shell reads it exactly and expands
 * nothing in it: single quotes in each, with each shell's own way of writing a quote inside them.
 * PowerShell also takes the typographic single quotes as quotes, so those are doubled too.
 *
 * @throws NextlyError (`INVALID_INPUT`) where `value` holds a control character, such as a line
 *   break, which would end the script's line wherever it is quoted.
 * @experimental
 */
export function quoteForShell(shell: CompletionShell, value: string): string {
  if ([...value].some(isControlCharacter)) {
    throw NextlyError.invalidInput({
      message: `Can't write a completion script that runs ${JSON.stringify(value)}: the path holds a control character, which no shell quoting keeps on one line. Run nextly from a path without one.`,
      logContext: { reason: "completion-unsafe-path" },
    });
  }
  switch (shell) {
    case "bash":
    case "zsh":
      return `'${value.replace(/'/g, `'\\''`)}'`;
    case "fish":
      return `'${value.replace(/[\\']/g, character => `\\${character}`)}'`;
    case "powershell":
      return `'${value.replace(/['\u2018\u2019\u201a\u201b]/g, quote => quote + quote)}'`;
  }
}

/** The command a script runs to ask for completions, each word quoted for `shell`. */
function askCommand(
  shell: CompletionShell,
  command: readonly string[]
): string {
  return [...command, COMPLETION_REQUEST, shell]
    .map(word => quoteForShell(shell, word))
    .join(" ");
}

/** The line that installs the script for `shell`, as its header and `--json` give it. */
const INSTALL: Readonly<Record<CompletionShell, string>> = {
  // A file, then a line that sources it: bash 3.2 can't `source <(...)`.
  bash: "nextly completion bash > ~/.nextly-completion.bash && echo 'source ~/.nextly-completion.bash' >> ~/.bashrc",
  zsh: "nextly completion zsh > ~/.nextly-completion.zsh && echo 'source ~/.nextly-completion.zsh' >> ~/.zshrc",
  fish: "nextly completion fish > ~/.config/fish/completions/nextly.fish",
  powershell: "nextly completion powershell >> $PROFILE",
};

/** What every script says about itself, after its first line. */
function header(shell: CompletionShell, comment: string[]): string[] {
  return [
    `# Install: ${INSTALL[shell]}`,
    ...comment,
    "# It asks the nextly that printed it, at the path below, for the words that may come next, and",
    "# reads each answer as a plain word: nothing it is given is run.",
    "",
  ];
}

function bashScript(ask: string): string[] {
  return [
    "# nextly completion for bash",
    ...header("bash", []),
    "_nextly_words() {",
    "  # Splits $1 into the words the shell would see, expanding and running nothing: blanks separate",
    "  # words, '...' and \"...\" keep their blanks, and a backslash keeps the character after it. A",
    "  # control operator outside quotes (&&, ||, ;, |, |&, &, or a subshell's opening paren) starts a",
    "  # new command, so only the words of the last command count; `>&` stays a redirection. Sets the",
    "  # caller's typed (that command's words before the last), current (the last, maybe empty), and",
    "  # prefix: the part of current that bash keeps when it completes, as readline finds it. That",
    "  # part ends at the last unquoted COMP_WORDBREAKS character (`:` and `=` among them), or where",
    "  # an unclosed quote opens, since bash splits nothing inside quotes.",
    '  local line="$1" word="" quote="" started="" char prev="" cut="" i=0',
    "  typed=()",
    '  while [ "$i" -lt "${#line}" ]; do',
    '    char="${line:$i:1}"',
    '    if [ "$quote" = "\'" ]; then',
    '      if [ "$char" = "\'" ]; then quote=""; else word="$word$char"; fi',
    '    elif [ "$quote" = \'"\' ]; then',
    '      if [ "$char" = \'"\' ]; then',
    '        quote=""',
    "      elif [ \"$char\" = '\\' ]; then",
    "        i=$((i + 1))",
    '        char="${line:$i:1}"',
    '        case "$char" in',
    "          '\"' | '\\' | '$' | '`') word=\"$word$char\" ;;",
    '          *) word="$word\\\\$char" ;;',
    "        esac",
    "      else",
    '        word="$word$char"',
    "      fi",
    "    else",
    '      case "$char" in',
    "        [[:blank:]])",
    '          if [ -n "$started" ]; then',
    '            typed+=("$word")',
    '            word=""',
    '            started=""',
    "          fi",
    '          cut=""',
    "          ;;",
    "        '&' | '|' | ';' | '(')",
    "          if [ \"$char\" = '&' ] && { [ \"$prev\" = '>' ] || [ \"$prev\" = '<' ]; }; then",
    '            word="$word$char"',
    "            started=1",
    "          else",
    "            typed=()",
    '            word=""',
    '            started=""',
    '            cut=""',
    "          fi",
    "          ;;",
    '        "\'" | \'"\') quote="$char"; started=1; cut="$word" ;;',
    "        '\\') i=$((i + 1)); word=\"$word${line:$i:1}\"; started=1 ;;",
    "        *)",
    '          word="$word$char"',
    "          started=1",
    '          case "$COMP_WORDBREAKS" in *"$char"*) cut="$word" ;; esac',
    "          ;;",
    "      esac",
    "    fi",
    '    prev="$char"',
    "    i=$((i + 1))",
    "  done",
    '  current="$word"',
    '  prefix="$cut"',
    "}",
    "",
    "_nextly_assignment() {",
    "  # Whether $1 is an assignment word (NAME=value), as the shell reads one before a command.",
    '  case "$1" in',
    "    [A-Za-z_]*=*) ;;",
    "    *) return 1 ;;",
    "  esac",
    '  case "${1%%=*}" in',
    "    *[!A-Za-z0-9_]*) return 1 ;;",
    "  esac",
    "  return 0",
    "}",
    "",
    "_nextly_completion() {",
    '  local current="" prefix="" answer start=0 found="" i name="${1##*/}"',
    "  local -a typed",
    '  [ -n "$name" ] || name=nextly',
    '  _nextly_words "${COMP_LINE:0:COMP_POINT}"',
    "  # nextly's own words follow its command word. Past any assignments, that is the first word",
    "  # named as bash names the command ($1) or nextly, which also passes prefix commands such as",
    "  # env, command or time; where none is, the first word that isn't an assignment.",
    '  while [ "$start" -lt "${#typed[@]}" ] && _nextly_assignment "${typed[$start]}"; do',
    "    start=$((start + 1))",
    "  done",
    "  i=$start",
    '  while [ "$i" -lt "${#typed[@]}" ]; do',
    '    case "${typed[$i]##*/}" in',
    '      nextly | "$name") found=$((i + 1)); break ;;',
    "    esac",
    "    i=$((i + 1))",
    "  done",
    '  if [ -n "$found" ]; then start=$found; else start=$((start + 1)); fi',
    "  # Each answer is a whole word; bash replaces only what follows prefix, so that is cut off.",
    "  COMPREPLY=()",
    "  while IFS= read -r answer; do",
    '    [ -n "$answer" ] && COMPREPLY+=("${answer#"$prefix"}")',
    `  done < <(${ask} "--current=$current" -- "\${typed[@]:$start}" 2>/dev/null)`,
    "}",
    "complete -o default -F _nextly_completion nextly",
  ];
}

function zshScript(ask: string): string[] {
  return [
    "#compdef nextly",
    "# nextly completion for zsh",
    ...header("zsh", [
      "# The line goes after compinit in ~/.zshrc. The file also works from a folder on $fpath, as _nextly.",
    ]),
    "_nextly() {",
    "  local -a answers candidates displays",
    "  local answer word description",
    `  answers=("\${(@f)$(${ask} "--current=\${words[CURRENT]}" -- "\${(@)words[2,CURRENT-1]}" 2>/dev/null)}")`,
    '  for answer in "${answers[@]}"; do',
    '    [[ -z "$answer" ]] && continue',
    "    word=\"${answer%%$'\\t'*}\"",
    '    description=""',
    "    [[ \"$answer\" == *$'\\t'* ]] && description=\"${answer#*$'\\t'}\"",
    '    candidates+=("$word")',
    '    if [[ -n "$description" ]]; then',
    '      displays+=("$word  -- $description")',
    "    else",
    '      displays+=("$word")',
    "    fi",
    "  done",
    "  if (( ${#candidates} )); then",
    '    compadd -l -d displays -- "${candidates[@]}"',
    "  else",
    "    _files",
    "  fi",
    "}",
    "",
    "# Loaded from $fpath, this file is _nextly itself; sourced, it registers it.",
    'if [[ "${funcstack[1]}" == _nextly ]]; then',
    '  _nextly "$@"',
    "elif (( ${+functions[compdef]} )); then",
    "  compdef _nextly nextly",
    "fi",
  ];
}

function fishScript(ask: string): string[] {
  return [
    "# nextly completion for fish",
    ...header("fish", []),
    "function __nextly_completion",
    "    set -l typed (commandline -opc)",
    "    # nextly's own words follow its command word: the first word named nextly, whatever path",
    "    # it was called by, which passes assignments and prefix commands such as env; where none",
    "    # is, the first word that isn't an assignment.",
    "    set -l start 0",
    "    for i in (seq (count $typed))",
    "        if test (string replace -r '.*/' '' -- $typed[$i]) = nextly",
    "            set start $i",
    "            break",
    "        end",
    "    end",
    "    if test $start -eq 0",
    "        for i in (seq (count $typed))",
    "            if not string match -qr '^[A-Za-z_][A-Za-z0-9_]*=' -- $typed[$i]",
    "                set start $i",
    "                break",
    "            end",
    "        end",
    "    end",
    "    if test $start -gt 0",
    "        set -e typed[1..$start]",
    "    end",
    "    set -l current (commandline -ct)",
    `    set -l answers (command ${ask} "--current=$current" -- $typed 2>/dev/null)`,
    "    if test (count $answers) -eq 0",
    '        __fish_complete_path "$current"',
    "        return",
    "    end",
    "    printf '%s\\n' $answers",
    "end",
    "",
    "complete -c nextly -f -a '(__nextly_completion)'",
  ];
}

function powershellScript(ask: string): string[] {
  return [
    "# nextly completion for PowerShell",
    ...header("powershell", []),
    "Register-ArgumentCompleter -Native -CommandName nextly -ScriptBlock {",
    "    param($wordToComplete, $commandAst, $cursorPosition)",
    "    # The words before the one being completed, without nextly's own.",
    "    $typed = @(",
    "        $commandAst.CommandElements |",
    "            Where-Object { $_.Extent.EndOffset -lt $cursorPosition } |",
    "            Select-Object -Skip 1 |",
    "            ForEach-Object {",
    "                if ($_ -is [System.Management.Automation.Language.StringConstantExpressionAst]) { $_.Value }",
    "                else { $_.Extent.Text }",
    "            }",
    "    )",
    `    $answers = & ${ask} "--current=$wordToComplete" '--' @typed 2>$null`,
    "    foreach ($answer in @($answers)) {",
    "        if ([string]::IsNullOrEmpty($answer)) { continue }",
    '        $parts = $answer -split "`t", 2',
    "        $word = $parts[0]",
    "        $description = $word",
    "        if ($parts.Count -gt 1 -and $parts[1]) { $description = $parts[1] }",
    "        [System.Management.Automation.CompletionResult]::new($word, $word, 'ParameterValue', $description)",
    "    }",
    "}",
  ];
}

const SCRIPTS: Readonly<Record<CompletionShell, (ask: string) => string[]>> = {
  bash: bashScript,
  zsh: zshScript,
  fish: fishScript,
  powershell: powershellScript,
};

/**
 * The completion script for `shell`, and the line that installs it. `command` is how the script
 * runs the `nextly` that printed it: Node's absolute path, its own arguments, then the CLI
 * entry's absolute path.
 *
 * @throws NextlyError (`INVALID_INPUT`) where a word of `command` holds a control character.
 * @experimental
 */
export function completionScript(
  shell: CompletionShell,
  command: readonly string[]
): { script: string; install: string } {
  const ask = askCommand(shell, command);
  return {
    script: `${SCRIPTS[shell](ask).join("\n")}\n`,
    install: INSTALL[shell],
  };
}
