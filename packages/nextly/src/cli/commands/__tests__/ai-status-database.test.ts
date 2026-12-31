/**
 * `nextly ai status` and `nextly ai setup --dry-run` start the site with the schema as stored, and
 * open its database read-only: a SQLite file that isn't there stays not there, its folder too,
 * and the run ends as one that couldn't connect.
 *
 * What separates a read-only open from a plausible broken one: a writable open, which makes the
 * file and its folder before anything refuses the run.
 */
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createContext } from "../../context";

// The config is read before the database is opened, and a config compiled
// at test time is not what this is about: a loaded one stands in for it.
vi.mock("../../utils/config-loader", () => ({
  loadConfig: () =>
    Promise.resolve({
      config: {},
      appConfig: {},
      pluginConsent: undefined,
      projectRoot: process.cwd(),
      dependencies: [],
    }),
}));
import { withLocalAISite } from "../ai-status";

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "nextly-ai-status-db-"));
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

describe("a read of the AI state on a database that isn't there", () => {
  it("makes neither the SQLite file nor its folder, and ends as one that couldn't connect", async () => {
    const file = join(root, "data", "missing.db");
    vi.stubEnv("DB_DIALECT", "sqlite");
    vi.stubEnv("DATABASE_URL", `file:${file}`);
    const context = createContext({});
    const work = vi.fn();
    const error = await withLocalAISite(
      context,
      ["ai", "status"],
      "plan-only",
      work
    ).then(
      () => undefined,
      (thrown: unknown) => thrown
    );
    // Ended at the connection: not before it, and not after it (the person
    // to act as, which a writable open would have reached).
    expect(String((error as Error).message)).toContain("could not connect");
    expect(work).not.toHaveBeenCalled();
    expect(existsSync(file)).toBe(false);
    expect(existsSync(join(root, "data"))).toBe(false);
  });
});
