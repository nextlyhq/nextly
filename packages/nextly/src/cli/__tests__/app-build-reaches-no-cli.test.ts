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

  it("does reach the keychain from the CLI program, so the walk can see it", async () => {
    const { packages } = await bundledFrom("cli/program.ts");
    expect(packages.has(KEYCHAIN)).toBe(true);
  });
});
