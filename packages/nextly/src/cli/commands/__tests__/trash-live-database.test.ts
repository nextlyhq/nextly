/**
 * `nextly trash list`, `restore` and `empty` on a database that is not on this machine: each is
 * refused before anything is read, with the run path's own refusal
 * (`OPERATION_LIVE_DATABASE_REFUSED`), and ends with exit 2. Neither the configuration is read
 * nor the database opened, so nothing can have changed.
 *
 * What would separate this from a plausible broken refusal: a command that reads the
 * configuration or opens the database before refusing (both are counted), one refused with
 * exit 1 as a failure rather than 2, and one refused with some other error (the code is read).
 */
import { afterEach, describe, expect, it, vi } from "vitest";

const reached = vi.hoisted(() => ({ config: 0, adapter: 0 }));

/** A run whose database is a live site's, as the run's line reads it. */
vi.mock("../../environment", async importOriginal => ({
  ...(await importOriginal<typeof import("../../environment")>()),
  runDatabaseTarget: () => ({
    kind: "server",
    target: "db.example.com:5432/shop",
    dialect: "PostgreSQL",
    place: "live",
  }),
}));

vi.mock("../../utils/config-loader", async importOriginal => ({
  ...(await importOriginal<typeof import("../../utils/config-loader")>()),
  loadConfig: async () => {
    reached.config += 1;
    throw new Error("the configuration was read");
  },
}));

vi.mock("../../utils/adapter", async importOriginal => ({
  ...(await importOriginal<typeof import("../../utils/adapter")>()),
  createCliAdapter: async () => {
    reached.adapter += 1;
    throw new Error("the database was opened");
  },
}));

import { createProgram } from "../../program";
import { commandAt } from "../../__tests__/helpers/answer-only-invocations";
import {
  trashEmptyAction,
  trashListAction,
  trashRestoreAction,
} from "../trash";

/** `process.exit`, stopped: the test's run ends where the command's would. */
class Exited extends Error {
  constructor(readonly code: number | undefined) {
    super(`process.exit(${String(code)})`);
  }
}

/** How `action` ended: its exit code and what it printed. */
async function ending(
  action: () => Promise<void>
): Promise<{ code: number | undefined; printed: string }> {
  const printed: string[] = [];
  const keep = (...args: unknown[]) => {
    printed.push(args.map(String).join(" "));
  };
  vi.spyOn(console, "error").mockImplementation(keep);
  vi.spyOn(console, "log").mockImplementation(keep);
  vi.spyOn(process, "exit").mockImplementation(code => {
    throw new Exited(typeof code === "number" ? code : undefined);
  });
  try {
    await action();
    return { code: undefined, printed: printed.join("\n") };
  } catch (error) {
    if (!(error instanceof Exited)) throw error;
    return { code: error.code, printed: printed.join("\n") };
  }
}

afterEach(() => {
  vi.restoreAllMocks();
  reached.config = 0;
  reached.adapter = 0;
});

describe("the trash commands on a database not on this machine", () => {
  const program = createProgram();
  const at = (verb: string) => commandAt(program, ["trash", verb]);

  it.each([
    ["list", () => trashListAction({}, at("list"))],
    ["restore", () => trashRestoreAction("entry-1", {}, at("restore"))],
    ["empty", () => trashEmptyAction({}, at("empty"))],
  ])(
    "refuses `trash %s` with exit 2 before reading anything",
    async (verb, action) => {
      const ended = await ending(action);

      expect(ended.code).toBe(2);
      expect(ended.printed).toContain("OPERATION_LIVE_DATABASE_REFUSED");
      expect(ended.printed).toContain(`nextly trash ${verb}`);
      expect(ended.printed).toContain("db.example.com:5432/shop");
      expect(reached).toEqual({ config: 0, adapter: 0 });
    }
  );
});
