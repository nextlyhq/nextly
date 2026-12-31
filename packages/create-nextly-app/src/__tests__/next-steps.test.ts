/**
 * The next steps a finished scaffold prints cover the development loop and
 * the deploy: start the server, what the development server's list of
 * changes not yet in a migration means, `nextly migrate:create` before
 * deploying, committing the migrations folder, and `nextly migrate` in the
 * deploy step. A project whose types were generated from a schema with nothing
 * in it yet is told so. A snapshot per template and database.
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ui } from "./clack-recorder";
import {
  HERMETIC,
  USER_AGENTS,
  captureConsole,
  installFakeManagers,
  makeWorkdir,
  removeWorkdir,
  runCli,
} from "./scaffold-harness";

vi.mock("@clack/prompts", async () =>
  (await import("./clack-recorder")).clack()
);
vi.mock("@nextlyhq/telemetry", async () =>
  (await import("./clack-recorder")).telemetry()
);
vi.mock("../connection-test/test-connection", async importOriginal => ({
  ...(await importOriginal<
    typeof import("../connection-test/test-connection")
  >()),
  testConnection: async () => ({
    ok: true,
    server: "PostgreSQL 17.2",
    database: "app",
  }),
}));

let dir: string;
let work: string;

beforeEach(async () => {
  ui.reset();
  captureConsole();
  dir = await makeWorkdir("nextly-next-steps-");
  work = path.join(dir, "work");
  await mkdir(work);
  await installFakeManagers(dir);
  vi.stubEnv("npm_config_user_agent", USER_AGENTS.pnpm);
  vi.stubEnv("DATABASE_URL", "");
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await removeWorkdir(dir);
});

/** The "Next steps" note the run printed, as shown. */
async function nextSteps(
  flags: string[],
  { folder = "my-app", cwd = work } = {}
): Promise<string> {
  const code = await runCli(
    [folder, "--yes", "--package-manager", "pnpm", ...flags, ...HERMETIC],
    { cwd }
  );
  const note = ui.out.find(line => line.endsWith(" Next steps"));
  expect(code, ui.out.join("\n")).toBe(0);
  expect(note).toBeDefined();
  // Without the note's title, and the usage data line, which says what this
  // machine's setting is rather than anything about the project.
  return (note ?? "")
    .replace(/ Next steps$/, "")
    .split("\n")
    .filter(line => !line.includes("usage data"))
    .join("\n")
    .trimEnd();
}

/**
 * What a run that generated its types says while the schema holds nothing:
 * every start but Plugin makes a Blank project for now, which declares none.
 */
const MINIMAL_TYPES = "Your generated types are minimal for now";

const APPS = [
  ["blank on SQLite", ["--start", "blank", "--db", "sqlite"]],
  [
    "blank on PostgreSQL with a connection string",
    [
      "--start",
      "blank",
      "--db",
      "postgres",
      "--database-url",
      "postgresql://app@db.example.com:5432/app",
    ],
  ],
  [
    "blank on PostgreSQL to set up later",
    ["--start", "blank", "--db", "postgres"],
  ],
  [
    "website on SQLite",
    ["--start", "website", "--db", "sqlite", "--features", "none"],
  ],
  [
    "blank on SQLite with --skip-install and SEO",
    [
      "--start",
      "blank",
      "--db",
      "sqlite",
      "--features",
      "seo",
      "--skip-install",
    ],
  ],
] as const;

describe("the next steps", () => {
  it.each(APPS)(
    "%s: cover the development loop and the deploy",
    async (_name, flags) => {
      const steps = await nextSteps([...flags]);

      // Start the server.
      expect(steps).toContain("pnpm dev");
      // What the development server's list of changes means.
      expect(steps).toMatch(/not yet in a migration/);
      // A migration written before deploying, and its folder committed.
      expect(steps).toContain("pnpm exec nextly migrate:create <name>");
      expect(steps).toMatch(/commit .*src\/db\/migrations/i);
      // The deploy step runs the migrations.
      expect(steps).toMatch(/deploy/i);
      expect(steps).toContain("nextly migrate ");
      // With nothing installed, no types were generated to speak of.
      expect(steps.includes(MINIMAL_TYPES)).toBe(
        !(flags as readonly string[]).includes("--skip-install")
      );
      expect(steps).toMatchSnapshot();
    }
  );

  // An existing app keeps its own build script, which runs no migration, so
  // the deploy step names the command rather than promising the build runs it.
  it("an existing app: the deploy step names nextly migrate before its build", async () => {
    const app = path.join(work, "app");
    await mkdir(path.join(app, "src", "app"), { recursive: true });
    await writeFile(
      path.join(app, "package.json"),
      JSON.stringify({
        name: "app",
        scripts: { build: "next build" },
        dependencies: {
          next: "^16.5.1",
          react: "^19.3.0",
          "react-dom": "^19.3.0",
        },
      })
    );
    await writeFile(path.join(app, "next.config.ts"), "export default {};\n");

    const steps = await nextSteps(["--db", "sqlite"], {
      folder: ".",
      cwd: app,
    });

    expect(steps).toContain("pnpm exec nextly migrate:create <name>");
    expect(steps).not.toMatch(/build runs nextly migrate/);
    expect(steps).toContain(
      "pnpm exec nextly migrate against the production database before next build"
    );
    expect(steps).toContain(MINIMAL_TYPES);
    expect(steps).toMatchSnapshot();
  });

  it("plugin: the playground, the tests and the publish", async () => {
    const steps = await nextSteps(["--start", "plugin"]);

    expect(steps).toContain("pnpm dev");
    expect(steps).not.toContain(MINIMAL_TYPES);
    expect(steps).toMatchSnapshot();
  });
});
