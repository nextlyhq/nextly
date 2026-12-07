/**
 * How the guided setup's connection test talks in the terminal: through the
 * installer's prompt layer, as the connection test's own prompt does, except
 * that a dry run, which changes nothing, never offers to create a missing
 * database.
 */
import type { ConnectionPromptIO } from "../connection-test/prompt";
import { ui } from "../output/ui";

/** An answer, or nothing when the prompt was cancelled. */
function unlessCancelled<T>(answer: T | symbol): T | undefined {
  return typeof answer === "symbol" || ui.isCancel(answer) ? undefined : answer;
}

/** The terminal's answers to the connection test; `dryRun` leaves out "create". */
export function connectionIO(options: { dryRun: boolean }): ConnectionPromptIO {
  const offered = (choices: Parameters<ConnectionPromptIO["choose"]>[1]) =>
    options.dryRun
      ? choices.filter(choice => choice.value !== "create")
      : choices;
  return {
    choose: async (message, choices) =>
      unlessCancelled(await ui.select({ message, options: offered(choices) })),
    askString: async message =>
      unlessCancelled(await ui.password({ message, mask: "*" })),
    connected: line => ui.log.success(line),
    warn: line => ui.log.warn(line),
    failed: line => ui.log.error(line),
  };
}
