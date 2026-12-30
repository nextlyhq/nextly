/**
 * Stored text as a terminal may show it. What people wrote is anyone's text, and a control
 * character in it (an escape sequence, a newline, DEL or a C1 control) would act on the terminal
 * or split a line, so each one is shown as a space. The marks that turn the direction of text are
 * left out, since with them a value can be shown as another than it is.
 *
 * @module cli/render/printable
 * @experimental
 */

/**
 * The marks that turn the direction of the text after them: embeddings, overrides and isolates.
 * The marks ordinary Arabic and Hebrew text uses, U+200E, U+200F and U+061C, turn no other text
 * and are none of them.
 */
const TURNS_DIRECTION = /[\u202a-\u202e\u2066-\u2069]/gu;

/**
 * `value` with each control character as a space and without the marks that turn its direction:
 * one line of text, shown as it reads, and nothing run.
 */
export function printable(value: string): string {
  return value.replace(/\p{Cc}/gu, " ").replace(TURNS_DIRECTION, "");
}
