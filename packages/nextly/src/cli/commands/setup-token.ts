/**
 * `nextly setup token` — give an operator a usable setup token without
 * reading the server's output.
 *
 * In production, until an install has an administrator, setup needs the
 * token a server start prints once. On a platform whose output is hard to
 * reach, this replaces it against the install's own database; the previous
 * token stops working. With `--generate`, it makes a value suitable for
 * `NEXTLY_SETUP_TOKEN` instead and touches nothing.
 *
 * The token is printed only with `--reveal`, in text and in the `--json`
 * document alike: what a terminal prints stays in its logs and in a coding
 * agent's transcript. Without it, the run says what it made, where it was
 * written, and the flag that prints one.
 *
 * @module cli/commands/setup-token
 */
import type { Command } from "commander";

import { claimFirstSetup } from "../../auth/setup-token/setup-gate";
import {
  SETUP_TOKEN_ENV,
  generateSetupToken,
  replaceSetupToken,
  type SetupTokenMeta,
  operatorSetupToken,
} from "../../auth/setup-token/setup-token";
import { NextlyError } from "../../errors/nextly-error";
import type { CommandContext, GlobalOptions } from "../context";
import { reportDryRun, type DryRunPlan } from "../dry-run";
import { exitWithError, type CliError } from "../errors";
import {
  setupAlreadyComplete,
  setupInProgress,
  setupTokenSetByEnv,
} from "../errors/areas/commands";
import { outputModeOf } from "../render/output-mode";
import { exitRun } from "../usage-data/exit";

import { SETUP_TOKEN_WORDS } from "./command-words";

/**
 * What the command concluded, for its shell to print and exit on: what it
 * made (a value for the variable, or a replacement in the install's
 * database), the token itself, and the lines that hand it over; or the
 * refusal the command ends with. The shell prints the token only when asked.
 */
export type SetupTokenCommandResult =
  | {
      ok: true;
      made: "generated" | "replaced";
      token: string;
      lines: string[];
    }
  | { ok: false; error: CliError };

/** A run that made a token. */
type MadeToken = Extract<SetupTokenCommandResult, { ok: true }>;

/**
 * The command's decisions, apart from connecting: kept separate so they are
 * tested against a store, and the shell around them only connects and prints.
 */
export async function setupTokenCommand(input: {
  generate: boolean;
  meta?: SetupTokenMeta;
  hasAdministrator?: () => Promise<boolean>;
  env?: Readonly<Record<string, string | undefined>>;
}): Promise<SetupTokenCommandResult> {
  if (input.generate) {
    const token = generateSetupToken();
    return {
      ok: true,
      made: "generated",
      token,
      lines: [
        `${SETUP_TOKEN_ENV}=${token}`,
        `Set this as ${SETUP_TOKEN_ENV} in the install's environment, then restart it.`,
      ],
    };
  }
  if (!input.meta || !input.hasAdministrator) {
    throw NextlyError.internal({
      logContext: { reason: "setup-token-command-without-store" },
    });
  }
  // Under the claim a setup holds from judging its token to spending it, so a
  // replacement never lands between the two: a leaked token a setup already
  // accepted cannot complete it after being replaced, nor delete its
  // replacement when it is spent.
  const claim = await claimFirstSetup(input.meta);
  if (!claim) return { ok: false, error: setupInProgress("setup-token") };
  let outcome: Awaited<ReturnType<typeof replaceSetupToken>>;
  try {
    if (await input.hasAdministrator()) {
      return { ok: false, error: setupAlreadyComplete("setup-token") };
    }
    outcome = await replaceSetupToken({ meta: input.meta, env: input.env });
  } finally {
    await claim.release();
  }
  if (outcome.kind === "operator-token") {
    return { ok: false, error: setupTokenSetByEnv(SETUP_TOKEN_ENV) };
  }
  return {
    ok: true,
    made: "replaced",
    token: outcome.token,
    lines: [outcome.line],
  };
}

/**
 * What replacing the setup token would do, asked as the command asks it and
 * written by nothing: no setup claim is taken and no token is made, so none
 * is printed. Each refusal is the real run's.
 */
export async function previewSetupToken(input: {
  hasAdministrator: () => Promise<boolean>;
  env?: Readonly<Record<string, string | undefined>>;
}): Promise<DryRunPlan> {
  if (await input.hasAdministrator()) {
    return {
      changes: [],
      refusals: [setupAlreadyComplete("setup-token").what],
    };
  }
  // The question `replaceSetupToken` asks before it stores anything.
  if (operatorSetupToken(input.env ?? process.env).kind !== "absent") {
    return {
      changes: [],
      refusals: [setupTokenSetByEnv(SETUP_TOKEN_ENV).what],
    };
  }
  return {
    changes: [
      {
        action: "write",
        target:
          "a new setup token in the install's store, replacing any current one",
      },
    ],
    notes: ["The new token is printed by a real run only."],
  };
}

interface SetupTokenCommandOptions {
  generate?: boolean;
  /** `--dry-run`: name the replacement, make and print no token. */
  dryRun?: boolean;
  /** `--reveal`: print the token, which is otherwise left out. */
  reveal?: boolean;
  /** `--json`: write one document, and everything else to standard error. */
  json?: boolean;
}

/** The command that prints a token of the kind `made`. */
function revealCommand(made: MadeToken["made"]): string {
  const words = `nextly ${SETUP_TOKEN_WORDS.join(" ")}`;
  return made === "generated"
    ? `${words} --generate --reveal`
    : `${words} --reveal`;
}

/**
 * What a run that made a token prints: the lines that hand it over with
 * `--reveal`; without it, what was made and where, and the command that
 * prints one, with no token in them.
 */
function setupTokenLines(made: MadeToken, reveal: boolean): string[] {
  if (reveal) return made.lines;
  return made.made === "generated"
    ? [
        `Made a value for ${SETUP_TOKEN_ENV}. It was written nowhere and is not printed, so terminal logs and transcripts don't keep it.`,
        `To make one and print it, run \`${revealCommand(made.made)}\`.`,
      ]
    : [
        "Replaced this install's setup token in its database; the one before no longer works.",
        "The new token is not printed, so terminal logs and transcripts don't keep it.",
        `To replace it again and print the new one, run \`${revealCommand(made.made)}\`.`,
      ];
}

/**
 * What a run that made a token answers under `--json`, `nextly.setup.token/1`:
 * what it made, where it was written, the token only with `--reveal` (null
 * otherwise), and the command that prints one.
 */
function setupTokenDocumentResult(
  made: MadeToken,
  reveal: boolean
): {
  made: MadeToken["made"];
  writtenTo: "database" | "nowhere";
  token: string | null;
  revealWith: string;
} {
  return {
    made: made.made,
    writtenTo: made.made === "replaced" ? "database" : "nowhere",
    token: reveal ? made.token : null,
    revealWith: revealCommand(made.made),
  };
}

/**
 * What a run concluded: a token made, a refusal, or a dry run's plan; nothing
 * where a dry run found no database, which it has named already.
 */
type SetupTokenRun =
  | { kind: "made"; made: MadeToken }
  | { kind: "refused"; error: CliError }
  | { kind: "previewed"; plan: DryRunPlan }
  | { kind: "said" };

/** Runs the command as asked, printing nothing of what it concluded. */
async function setupTokenRun(
  options: SetupTokenCommandOptions,
  context: CommandContext
): Promise<SetupTokenRun> {
  // `--generate` touches nothing, so it loads none of the database code a run
  // over the install's store does, and a dry run of it is the same run.
  const result = options.generate
    ? await setupTokenCommand({ generate: true })
    : await overStore(options, context);
  if ("kind" in result) return result;
  return result.ok
    ? { kind: "made", made: result }
    : { kind: "refused", error: result.error };
}

export async function runSetupTokenCommand(
  options: SetupTokenCommandOptions,
  context: CommandContext
): Promise<void> {
  const { logger } = context;
  const ran = await setupTokenRun(options, context);
  switch (ran.kind) {
    case "refused":
      return exitWithError(logger, ran.error);
    case "previewed":
      reportDryRun(logger, ran.plan);
      return;
    case "said":
      return;
    case "made":
      for (const line of setupTokenLines(ran.made, options.reveal === true)) {
        logger.info(line);
      }
  }
}

/**
 * The run over the install's store, and what it concluded; a dry run's plan
 * under `--dry-run`. The code that reads the store is imported here, where a
 * run first needs it.
 */
async function overStore(
  options: SetupTokenCommandOptions,
  context: CommandContext
): Promise<SetupTokenCommandResult | SetupTokenRun> {
  const { logger } = context;
  const [{ loadConfig }, { withAdapter }, { setupTokenStore }] =
    await Promise.all([
      import("../utils/config-loader"),
      import("../utils/adapter"),
      import("./setup-token-store"),
    ]);
  // The config first, as every command that reads the database loads it: it
  // publishes the configured PostgreSQL schema the connection resolves in, so
  // an install in `cms` has its token replaced there, not in `public`.
  await loadConfig({
    configPath: context.options.config,
    cwd: context.options.cwd,
  });
  if (options.dryRun === true) {
    const plan = await previewOverStore(logger);
    return plan === undefined ? { kind: "said" } : { kind: "previewed", plan };
  }
  // The connection refuses a missing or unusable database setting itself.
  return withAdapter(
    adapter =>
      setupTokenCommand({
        generate: false,
        ...setupTokenStore(adapter, logger),
      }),
    { logger }
  );
}

/**
 * The dry run over the install's store, opened read-only: a database that is
 * not there is named as the refusal, and nothing is answered.
 */
async function previewOverStore(
  logger: CommandContext["logger"]
): Promise<DryRunPlan | undefined> {
  const { openCommandAdapter } = await import("../utils/adapter");
  const { setupTokenStore } = await import("./setup-token-store");
  const adapter = await openCommandAdapter({ dryRun: true }, logger);
  if (adapter === undefined) return undefined;
  try {
    const { hasAdministrator } = setupTokenStore(adapter, logger);
    return await previewSetupToken({ hasAdministrator });
  } finally {
    await adapter.disconnect();
  }
}

/**
 * The action of `nextly setup token` and its old name, loaded when it runs,
 * building its context with the factory the program hands in. Under `--json`
 * it writes one document, in which the token appears only with `--reveal`.
 */
export function setupTokenAction(
  createContext: (options: GlobalOptions) => CommandContext
): (cmdOptions: SetupTokenCommandOptions, cmd: Command) => Promise<void> {
  return async (cmdOptions: SetupTokenCommandOptions, cmd: Command) => {
    const context = createContext(cmd.optsWithGlobals());
    const mode = outputModeOf(cmdOptions, process.env);
    if (mode === "text") {
      try {
        await runSetupTokenCommand(cmdOptions, context);
      } catch (error) {
        exitWithError(context.logger, error);
      }
      return;
    }
    const { runRendered } = await import("../render/run-rendered");
    const reveal = cmdOptions.reveal === true;
    const exitCode = await runRendered<
      | ReturnType<typeof setupTokenDocumentResult>
      | { dryRun: true; plan: DryRunPlan | null }
    >({
      operation: { id: "setup.token", version: 1 },
      // The new words, also when the old name ran.
      command: SETUP_TOKEN_WORDS,
      mode,
      run: async () => {
        const ran = await setupTokenRun(cmdOptions, context);
        switch (ran.kind) {
          case "refused":
            return { exitCode: 1, result: null, errors: [ran.error] };
          case "previewed":
            return { exitCode: 0, result: { dryRun: true, plan: ran.plan } };
          // The dry run's refusal was reported as it would end the real run; it made nothing.
          case "said":
            return { exitCode: 0, result: { dryRun: true, plan: null } };
          case "made":
            return {
              exitCode: 0,
              result: setupTokenDocumentResult(ran.made, reveal),
            };
        }
      },
      renderText: () => {},
    });
    await exitRun(exitCode);
  };
}
