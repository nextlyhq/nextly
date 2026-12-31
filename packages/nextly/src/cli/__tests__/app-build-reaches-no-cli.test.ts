/**
 * An app's build never reaches the command line's program or its keychain.
 *
 * A Next.js app bundles what its routes import, following `import()` as well,
 * and a bundler cannot place a native module (the keychain binding's `.node`
 * file) in a server chunk: reaching it fails the app's production build. The
 * command line's program registers every command, `login` among them, so a
 * module the app loads that imports the program brings the keychain with it.
 * Commands take their context from `cli/context`, which registers nothing.
 *
 * What would separate a clean graph from a broken one:
 * - a command importing a value from the program again, which the walk
 *   reaches through the boot path's `import()` of the migrate command;
 * - a walk that skips `import()`, which the control on the program itself shows.
 */
import { describe, expect, it } from "vitest";

import { runtimeImportsOf } from "./helpers/runtime-imports";

/** The native keychain binding, which no app build can place. */
const KEYCHAIN = "@napi-rs/keyring";

/** What a bundler reaches from `entry`, following `import()` too. */
async function bundledFrom(entry: string) {
  return runtimeImportsOf(entry, { followDynamic: true });
}

describe("what an app's build reaches", () => {
  it.each(["init.ts", "routeHandler.ts", "api/media-handlers.ts"])(
    "reaches neither the CLI program nor the keychain from %s",
    async entry => {
      const { modules, packages } = await bundledFrom(entry);
      expect(modules.filter(file => file === "cli/program.ts")).toEqual([]);
      expect(packages.get(KEYCHAIN)).toBeUndefined();
    }
  );

  // A command's registration (`*.command.ts`) brings `commander` and the
  // terminal's own run, and printing a run's first line is the program's
  // alone. A development server bundles every module the app reaches, so
  // neither may be in an app's graph: the boot path takes the work a command
  // does, never the command, and a site's catalogue of commands declares
  // first lines without printing them.
  it.each(["init.ts", "routeHandler.ts", "api/media-handlers.ts"])(
    "reaches no command registration and no first-line printing from %s",
    async entry => {
      const { modules } = await bundledFrom(entry);
      expect(
        modules.filter(
          file =>
            /^cli\/commands\/.*\.command\.ts$/.test(file) ||
            file === "cli/first-line-print.ts"
        )
      ).toEqual([]);
    }
  );

  // Stopping a command ends the process (`stop-with-command`), and a command's
  // usage data is sent as the process exits (`usage-data/`). Both belong to a
  // terminal run: in a running site's graph, a helper that ends the process is
  // one call away from taking the site down with it. The one usage-data module
  // a site may reach is `run-error`: the error reporting the boot path's
  // migrate shares records a code there, and it imports nothing and ends
  // nothing, a variable holding the last code printed.
  it.each(["init.ts", "routeHandler.ts", "api/media-handlers.ts"])(
    "reaches no process-ending helper and no command usage data from %s",
    async entry => {
      const { modules } = await bundledFrom(entry);
      expect(
        modules.filter(
          file =>
            file === "cli/utils/stop-with-command.ts" ||
            (file.startsWith("cli/usage-data/") &&
              file !== "cli/usage-data/run-error.ts")
        )
      ).toEqual([]);
    }
  );

  it("does reach the process-ending helper from the CLI program, so the walk can see it", async () => {
    const { modules } = await bundledFrom("cli/program.ts");
    expect(modules).toContain("cli/utils/stop-with-command.ts");
  });

  it("does reach the keychain from the CLI program, so the walk can see it", async () => {
    const { packages } = await bundledFrom("cli/program.ts");
    expect(packages.has(KEYCHAIN)).toBe(true);
  });
});
