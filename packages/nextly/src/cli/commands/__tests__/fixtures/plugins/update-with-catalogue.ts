/**
 * `nextly plugins update`, run in a process of its own as a shell runs it,
 * with the catalogue a release would ship once a Labs plugin graduated. The
 * shipped catalogue has no graduated plugin, and the command reads none from
 * anywhere else, so a test hands its own here: the given name, then the path
 * of a catalogue file. Prints the result as one JSON document and ends with
 * the run's exit code.
 */
import { readFileSync } from "node:fs";

import { readPluginCatalogue } from "../../../../../plugins/catalogue/catalogue";
import { createContext } from "../../../../context";
import { runUpdate } from "../../../plugins-update";

/** The update with the catalogue the arguments name, its result printed. */
async function update(): Promise<void> {
  const [given, cataloguePath] = process.argv.slice(2);
  if (given === undefined || cataloguePath === undefined) {
    process.stderr.write(
      "usage: update-with-catalogue <name> <catalogue.json>\n"
    );
    process.exit(2);
  }
  const catalogue = readPluginCatalogue(
    JSON.parse(readFileSync(cataloguePath, "utf8")) as Parameters<
      typeof readPluginCatalogue
    >[0]
  );
  const outcome = await runUpdate(
    given,
    { yes: true, cwd: process.cwd() },
    createContext({ noColor: true }),
    { catalogue }
  );
  process.stdout.write(
    `${JSON.stringify({
      result: outcome.result,
      error:
        outcome.error === undefined
          ? null
          : { code: outcome.error.code, what: outcome.error.what },
    })}\n`
  );
  process.exit(outcome.exitCode);
}

// The update runs the add's apply as `nextly plugins add` in a process of its
// own, started as this one was: such a run is the CLI's.
if (process.argv[2] === "plugins") {
  const { runCli } = await import("../../../../run");
  await runCli(process.argv);
} else {
  await update();
}
