/**
 * The declaration of `nextly users:clear-plaintext-passwords`: its options and
 * help, with the action loaded from `./clear-plaintext-passwords` only when
 * the command runs.
 */
import type { Command } from "commander";

import type { CommandContext, GlobalOptions } from "../context";
import { DATABASE_LINE, declareFirstLine } from "../first-line";
import { lazyAction } from "../lazy-action";

import {
  CLEAR_PLAINTEXT_PASSWORDS_COMMAND,
  CONFIRM_DEFAULT_HASHER,
} from "./command-words";

export function registerClearPlaintextPasswordsCommand(
  program: Command,
  createContext: (options: GlobalOptions) => CommandContext
): void {
  declareFirstLine(
    program
      .command(CLEAR_PLAINTEXT_PASSWORDS_COMMAND)
      .description(
        "Find accounts holding a password stored as given, and with --apply clear it and end their sessions"
      )
      .option(
        "--apply",
        "Clear the values (without this, the command only previews)",
        false
      )
      .option(
        CONFIRM_DEFAULT_HASHER,
        "With --apply: state that every stored password was written by core's bcrypt or by the passwordHasher in nextly.config.ts, now and earlier",
        false
      )
      .action(
        lazyAction(async () =>
          (
            await import("./clear-plaintext-passwords")
          ).clearPlaintextPasswordsAction(createContext)
        )
      ),
    DATABASE_LINE
  );
}
