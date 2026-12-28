/**
 * Stored text as a terminal may show it. What people wrote is anyone's text, and a control
 * character in it (an escape sequence, a newline, DEL or a C1 control) would act on the terminal
 * or split a line, so each one is shown as a space.
 *
 * @module cli/render/printable
 * @experimental
 */

/** `value` with each control character as a space: one line of text, and nothing run. */
export function printable(value: string): string {
  return value.replace(/\p{Cc}/gu, " ");
}
