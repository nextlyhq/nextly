/**
 * A `nextly` entry point for the usage-data process tests: the CLI's own run
 * path (`runCli`) with commands the CLI does not have added, so every way a
 * run can end, and every kind of name, is reached through the one path the
 * real entry point takes. The real commands are all still there.
 */
import type { OperationSource } from "../../../operations/definition";
import { addOperationCommands, type BuiltOperation } from "../../render/build";
import { runCli } from "../../run";
import { declareRunsUntilStopped } from "../../usage-data/runs-until-stopped";
import { exitStopped } from "../../utils/stop-with-command";

import { MARKER } from "./usage-fixture-marker";

type FixtureOperation = BuiltOperation & { source?: OperationSource };

/** An operation built as the list builds one, from its words and where it comes from. */
function op(
  command: string[],
  extra: Partial<FixtureOperation> = {}
): FixtureOperation {
  return {
    id: command.join("."),
    version: 1,
    command,
    summary: `Run ${command.join(" ")}`,
    doors: ["local"],
    exitCodes: [],
    dryRun: false,
    long: false,
    ...extra,
  };
}

/** Keeps the process running until it is stopped, once it has said so. */
function runUntilStopped(): Promise<never> {
  process.stderr.write("fixture: running\n");
  setInterval(() => {}, 1000);
  return new Promise<never>(() => {});
}

runCli(process.argv, {
  extend: program => {
    program
      .command("exit-with <code>")
      .description("Exit with <code> through process.exit")
      .action((code: string) => process.exit(Number(code)));
    program
      .command("end-with <code>")
      .description("End on its own with <code> as the exit code")
      .action((code: string) => {
        process.exitCode = Number(code);
      });
    program
      .command("throw")
      .description("Throw an error whose message holds a project's path")
      .action(() => {
        throw new Error(`failed in /home/${MARKER}/project`);
      });
    program
      .command("stopped")
      .description("End as a stopped command does")
      .action(() => exitStopped(() => "nothing was changed"));
    program
      .command("wait")
      .description("Run until Ctrl+C")
      .action(runUntilStopped);
    declareRunsUntilStopped(
      program
        .command("serve")
        .description("Run until stopped, as a server does")
        .action(runUntilStopped)
    );
    addOperationCommands(
      program,
      [
        op(["content", MARKER, "create"]),
        op(["seo", "audit"], {
          source: { kind: "plugin", name: "@nextlyhq/plugin-seo" },
        }),
        op([MARKER, "list"], {
          source: { kind: "plugin", name: `@acme/${MARKER}` },
        }),
        op(["widgets", "list"], {
          aliases: [
            {
              command: ["widgets:list"],
              addedIn: "0.0.1",
              removableFrom: "9.9.9",
            },
          ],
        }),
      ],
      () => Promise.resolve(() => undefined)
    );
  },
}).catch(error => {
  console.error("Fatal error:", error);
  process.exit(1);
});
