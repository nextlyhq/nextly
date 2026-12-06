/**
 * Runs one command with its usage data marked for the test project:
 * `node ../../scripts/as-test-project.mjs next dev`.
 *
 * package.json scripts use it rather than `NEXTLY_TELEMETRY_PROJECT=test next dev`
 * because that prefix is POSIX shell syntax, and pnpm runs scripts through
 * cmd.exe on Windows, where it fails. The command runs through `pnpm exec`,
 * so it resolves from the package's own `node_modules/.bin` exactly as the
 * bare script did, by the same spawn rules the dev wrapper uses.
 */
import { spawn } from "node:child_process";

import { pnpmInvocation, treeKillCommand } from "./pnpm-invocation.mjs";
import { markTestProject } from "./usage-data-test-project.mjs";

const argv = process.argv.slice(2);
if (argv.length === 0) {
  console.error("usage: node scripts/as-test-project.mjs <command> [args...]");
  process.exit(64);
}

markTestProject();
const { command, args, shell } = pnpmInvocation(
  ["exec", ...argv],
  process.platform,
  process.env
);
const child = spawn(command, args, { stdio: "inherit", shell });

// A terminal's Ctrl-C reaches the whole process group already; a signal sent
// to this process alone (a task runner stopping it) is passed on, so the
// command is never left running without its parent. On Windows `child` is the
// cmd.exe that pnpmInvocation asks for, so killing the handle would stop the
// shell and leave the command running; treeKillCommand gives the tree kill
// that reaches it, and null on POSIX, where the handle is pnpm itself.
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    const treeKill = treeKillCommand(child.pid);
    if (!treeKill) {
      child.kill(signal);
      return;
    }
    const killer = spawn(treeKill.command, treeKill.args, { stdio: "ignore" });
    killer.on("error", () => child.kill(signal));
  });
}

child.on("error", error => {
  console.error(`as-test-project: could not start ${argv[0]}: ${error.message}`);
  process.exit(1);
});
child.on("exit", (code, signal) => {
  if (signal) {
    // End the same way the command did, so a caller sees the signal. The
    // forwarding handler is removed first, or it would swallow it.
    process.removeAllListeners(signal);
    process.kill(process.pid, signal);
  } else {
    process.exit(code ?? 1);
  }
});
