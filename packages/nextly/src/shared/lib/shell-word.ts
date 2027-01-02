/**
 * A value inside a command that is printed for a person to paste.
 *
 * Every command Nextly prints with a path, a version range or an option's
 * value quotes it here, for the shells of the system it runs on:
 *
 * - macOS and Linux: single quotes, which keep every character as it is.
 * - Windows: double quotes, the one kind the Command Prompt, PowerShell and
 *   Git Bash all read. The Command Prompt takes a single quote for a part of
 *   the value.
 *
 * The value need not be the person's own: a file's name, or what a coding tool
 * typed, stands in such a line too. So one a shell could still act on is not
 * printed in it. A placeholder stands in its place, to fill in by hand.
 *
 * @module shared/lib/shell-word
 */

/** Characters no shell of the system treats apart. A backslash is none of them: Git Bash drops it. */
const PLAIN_ON_WINDOWS = /^[\w.:/=@+-]+$/;
const PLAIN = /^[\w.,:/=@%+-]+$/;

/**
 * What no quoting holds: a control character anywhere, since a line break ends
 * the line a person pastes. On Windows also what one of its shells reads inside
 * double quotes: a variable or a command (`$`, a backtick, `%`, `!`), and a
 * quote, which for PowerShell the curly ones are too.
 */
const NOT_HELD = /\p{Cc}/u;
const NOT_HELD_ON_WINDOWS = /[\p{Cc}$`%!"\u201c-\u201e]/u;

/** A placeholder in a printed command: `<folder>`. */
const PLACEHOLDER = /<[a-z]+>/;

/**
 * `value` as one word of a command, for the shells of `platform`; `<name>`
 * where no quoting holds it.
 */
export function shellWord(
  value: string,
  name = "value",
  platform: NodeJS.Platform = process.platform
): string {
  if (platform !== "win32") {
    if (PLAIN.test(value)) return value;
    if (NOT_HELD.test(value)) return `<${name}>`;
    return `'${value.replaceAll("'", `'\\''`)}'`;
  }
  if (PLAIN_ON_WINDOWS.test(value)) return value;
  if (NOT_HELD_ON_WINDOWS.test(value)) return `<${name}>`;
  // A backslash before the closing quote would escape it, so one that ends the value is doubled.
  return `"${value.replace(/\\+$/, "$&$&")}"`;
}

/**
 * What to say after `command`, printed to be run as it is: nothing, or, where a
 * placeholder stands in it, to put the value in by hand.
 */
export function placeholderNote(command: string): string {
  const [placeholder] = PLACEHOLDER.exec(command) ?? [];
  return placeholder === undefined
    ? ""
    : ` Put your own value in place of ${placeholder}: it holds a character a shell could act on, so it is not printed.`;
}
