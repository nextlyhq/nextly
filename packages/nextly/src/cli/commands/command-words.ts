/**
 * The words a command's registration and the work it runs both name: a
 * command's own name, a flag the work checks for, an environment variable it
 * reads.
 *
 * They live here, importing nothing, so the work can name them without
 * importing the command's registration (`*.command.ts`). The registration
 * brings `commander` and the run's first line, which reads the terminal's
 * environment, and an app reaches the work through its boot path (the
 * migrate core at a development start), where a development server bundles
 * every module it reaches.
 *
 * @module cli/commands/command-words
 */

/** `nextly users:create-admin`. */
export const CREATE_ADMIN_COMMAND = "users:create-admin";

/** The words `nextly setup token` is typed with. */
export const SETUP_TOKEN_WORDS = ["setup", "token"] as const;

/** Where the first administrator's password is read from when no prompt can ask for it. */
export const ADMIN_PASSWORD_ENV = "NEXTLY_ADMIN_PASSWORD";

/** `nextly users:clear-plaintext-passwords`. */
export const CLEAR_PLAINTEXT_PASSWORDS_COMMAND =
  "users:clear-plaintext-passwords";

/** The flag `--apply` also needs there: the operator's word on the hasher. */
export const CONFIRM_DEFAULT_HASHER = "--confirm-default-hasher";

/** The migration name `nextly migrate:baseline` uses when the operator supplies none. */
export const DEFAULT_BASELINE_NAME = "baseline";
