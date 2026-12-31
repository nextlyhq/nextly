/**
 * The declarations of `nextly login` and `nextly logout` (@experimental),
 * with each action loaded from its own module only when it runs, so the
 * keychain's native binding is never loaded to start the command line.
 *
 * Neither takes a password or a token, by option or argument: a sign-in is
 * approved by a person in the browser or on another device, never typed.
 */
import type { Command } from "commander";

import { withDryRun } from "../dry-run";
import { declareFirstLine, startLine } from "../first-line";
import { lazyAction } from "../lazy-action";

/** Registers `nextly login` and `nextly logout`. */
export function registerLoginCommands(program: Command): void {
  declareFirstLine(
    withDryRun(program.command("login"))
      .description(
        "Sign this command line in to a live site, through the browser or by phone (experimental)"
      )
      .argument(
        "<site>",
        "The site's https address, for example https://example.com, or the name this project saves it under"
      )
      .option(
        "--device",
        "Sign in by phone: show a short code and a link to open on a device signed in to the site's admin"
      )
      .action(lazyAction(async () => (await import("./login")).loginAction)),
    startLine("Signing in to the site...", "no database")
  );

  declareFirstLine(
    withDryRun(program.command("logout"))
      .description(
        "Sign this command line out of a site: revoked on the site and removed from this machine (experimental)"
      )
      .argument(
        "<site>",
        "The site's https address, as it was signed in to, or the name this project saves it under"
      )
      .action(lazyAction(async () => (await import("./logout")).logoutAction)),
    startLine("Signing out of the site...", "no database")
  );
}
