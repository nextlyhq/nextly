/**
 * A question cancelled (Ctrl+C) while a plan is being applied, such as the
 * consent to delete data in the database step: every file the run changed is
 * put back and the run ends as interrupted. No signal is sent for it, since on
 * Windows that ends the process before anything is put back; so this says the
 * same on every system.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as clack from "@clack/prompts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { raiseSignal } from "../../../shared/lib/raise-signal";
import { answered } from "../../utils/prompt-cancelled";

import { applyPlan } from "./apply";
import { PLUGIN_ADD_APPLY_STEPS } from "./plan";

let root: string;
const kill = vi.fn((): true => true);

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "nextly-cancelled-apply-"));
  writeFileSync(join(root, "nextly.config.ts"), "config\n");
  kill.mockClear();
  vi.spyOn(process, "kill").mockImplementation(kill);
  // A cancelled question gives whoever holds the interrupt ten seconds.
  const later = globalThis.setTimeout;
  vi.spyOn(globalThis, "setTimeout").mockImplementation(((
    run: () => void,
    ms?: number
  ) => later(run, ms === 10_000 ? 20 : ms)) as typeof setTimeout);
});

afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = undefined;
  rmSync(root, { recursive: true, force: true });
});

/** The apply, its config step writing the file, and its database step asking `question`. */
const applying = (question: () => Promise<unknown>) =>
  applyPlan({
    cwd: root,
    touches: { files: ["nextly.config.ts"], folders: [] },
    steps: PLUGIN_ADD_APPLY_STEPS.map(step => ({
      step,
      run: async () => {
        if (step === "config") {
          writeFileSync(join(root, "nextly.config.ts"), "with the plugin\n");
        }
        if (step === "database") await question();
        return { outcome: "done" as const };
      },
    })),
    reinstall: async () => "not-needed",
    installedPackages: async () => [],
  });

const cancelled = () => answered(clack.CANCEL_SYMBOL);

it.each([
  ["", cancelled],
  [
    ", with a lock held that lets go and hands the interrupt on",
    async () => {
      // As the schema lock does: it listens while held, and once.
      process.prependOnceListener("SIGINT", () => {
        void Promise.resolve().then(() => raiseSignal("SIGINT"));
      });
      return cancelled();
    },
  ],
])("puts the files back and ends as interrupted%s", async (_, question) => {
  const { applied: said, exitCode } = await applying(question);

  expect(exitCode).toBe(130);
  expect(said.status).toBe("stopped");
  expect(said.failedStep).toBe("database");
  expect(readFileSync(join(root, "nextly.config.ts"), "utf8")).toBe("config\n");
  expect(kill).not.toHaveBeenCalled();
});
