/**
 * Every answer in the setup plan has a flag, and every value each flag takes
 * reaches the plan: each run here is the real program with standard input
 * closed, reading the value back from the plan its `--dry-run --json`
 * document holds.
 */
import { mkdir } from "node:fs/promises";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  AGENT_RULES,
  CODING_TOOLS,
  FEATURES,
  HOSTS,
  IMAGE_STORAGES,
  PLAN_DATABASES,
  PLAN_PACKAGE_MANAGERS,
  STARTS,
} from "../plan";

import { PINNED, documentOf, dryRunPlan, run } from "./flags-harness";
import { makeWorkdir, removeWorkdir } from "./scaffold-harness";

vi.mock("@clack/prompts", async () =>
  (await import("./clack-recorder")).clack()
);
vi.mock("@nextlyhq/telemetry", async () =>
  (await import("./clack-recorder")).telemetry()
);
// The server a connection string names is not there; the test before
// writing answers "connected", as non-interactive-flags.test.ts has it.
vi.mock("../connection-test", async importOriginal => ({
  ...(await importOriginal<typeof import("../connection-test")>()),
  testConnection: async () => ({
    ok: true,
    server: "PostgreSQL 17.2",
    database: "app",
  }),
}));

let dir: string;
let work: string;

beforeEach(async () => {
  dir = await makeWorkdir("nextly-flag-values-");
  work = path.join(dir, "work");
  await mkdir(work);
  vi.stubEnv("DATABASE_URL", "");
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await removeWorkdir(dir);
});

const plan = (args: string[]) =>
  dryRunPlan(["my-app", "--yes", ...args], { cwd: work });

describe("a flag for every answer, read back from the plan", () => {
  for (const start of STARTS) {
    it(`--start ${start}`, async () => {
      expect((await plan(["--start", start])).start).toBe(start);
    });
  }

  for (const host of HOSTS) {
    it(`--host ${host}`, async () => {
      expect(await plan(["--host", host, "--db", "sqlite"])).toMatchObject({
        host,
      });
    });
  }

  for (const db of PLAN_DATABASES) {
    it(`--db ${db}`, async () => {
      expect((await plan(["--db", db])).db).toBe(db);
    });
  }

  for (const feature of FEATURES) {
    it(`--features ${feature}`, async () => {
      expect(await plan(["--features", feature])).toMatchObject({
        features: [feature],
      });
    });
  }

  it("--features takes a list, kept in the list's order", async () => {
    expect(
      await plan(["--features", "forms,page-builder,seo,languages"])
    ).toMatchObject({
      features: ["page-builder", "seo", "forms", "languages"],
    });
  });

  it("--features none", async () => {
    expect(await plan(["--features", "none"])).toMatchObject({ features: [] });
  });

  it("--languages, English first", async () => {
    expect(
      await plan(["--features", "languages", "--languages", "fr,pt-BR"])
    ).toMatchObject({ languages: ["en", "fr", "pt-BR"] });
  });

  for (const images of IMAGE_STORAGES) {
    it(`--images ${images}`, async () => {
      expect(await plan(["--images", images])).toMatchObject({ images });
    });
  }

  for (const tool of CODING_TOOLS) {
    it(`--agents ${tool}`, async () => {
      expect((await plan(["--agents", tool])).agents).toEqual([tool]);
    });
  }

  it("--agents takes a list, and none", async () => {
    expect((await plan(["--agents", "codex,claude-code"])).agents).toEqual([
      "claude-code",
      "codex",
    ]);
    expect((await plan(["--agents", "none"])).agents).toEqual([]);
  });

  for (const rules of AGENT_RULES) {
    it(`--agent-rules ${rules}`, async () => {
      expect(
        (await plan(["--agents", "cursor", "--agent-rules", rules])).agentRules
      ).toBe(rules);
    });
  }

  for (const manager of PLAN_PACKAGE_MANAGERS) {
    it(`--package-manager ${manager}`, async () => {
      expect((await plan(["--package-manager", manager])).packageManager).toBe(
        manager
      );
    });
  }

  it("--git and --no-git", async () => {
    expect((await plan(["--git"])).git).toBe(true);
    expect((await plan(["--no-git"])).git).toBe(false);
  });

  it("--database-url gives the connection string, which the plan never holds", async () => {
    const url = "postgresql://ada:s3cret-pw@db.example.com:5432/app";
    const result = await run(
      [
        "my-app",
        "--yes",
        "--db",
        "postgres",
        "--database-url",
        url,
        ...PINNED,
        "--dry-run",
        "--json",
      ],
      { cwd: work }
    );
    expect(result.code).toBe(0);
    expect(documentOf(result).result?.plan.db).toBe("postgres");
    for (const text of [result.stdout, result.stderr, result.shown]) {
      expect(text).not.toContain("s3cret-pw");
      expect(text).not.toContain("ada:");
    }
  });
});

describe("--database-url without --db", () => {
  it("is checked against the database the host's default picks, under --yes", async () => {
    const plan = await dryRunPlan(
      [
        "my-app",
        "--yes",
        "--host",
        "vercel",
        "--database-url",
        "postgresql://localhost:5432/app",
      ],
      { cwd: work }
    );
    expect(plan.db).toBe("postgres");
  });

  it("is still refused where no database is chosen or defaulted to a server", async () => {
    const result = await run(
      ["my-app", "--yes", "--database-url", "postgresql://localhost:5432/app"],
      { cwd: work }
    );
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("needs --database too");
  });
});

describe("--database-url for a Plugin", () => {
  it("is set aside with a notice, as a real run sets it aside, and the plan keeps SQLite", async () => {
    const result = await run(
      [
        "my-plugin",
        "--yes",
        "--template",
        "plugin",
        "--database",
        "postgresql",
        "--database-url",
        "postgresql://localhost:5432/app",
        "--dry-run",
        "--json",
      ],
      { cwd: work }
    );
    expect(result.code, `${result.stderr}\n${result.shown}`).toBe(0);
    expect(documentOf(result).result?.plan.db).toBe("sqlite");
    expect(`${result.shown}\n${result.stderr}`).toContain(
      "--database-url does not apply"
    );
  });
});

describe("an answer the plan leaves out", () => {
  it("--agent-rules beside --agents none is left out for want of coding tools, on a Plugin too", async () => {
    const result = await run(
      [
        "my-plugin",
        "--yes",
        "--start",
        "plugin",
        "--agents",
        "none",
        "--agent-rules",
        "yes",
        "--dry-run",
        "--json",
      ],
      { cwd: work }
    );
    expect(result.code, result.stderr).toBe(0);
    expect(result.stderr).toContain(
      "--agent-rules was left out: no coding tools are set up."
    );
    expect(result.stderr).not.toContain("--agent-rules was left out: a Plugin");
  });
});

describe("a value outside a flag's list", () => {
  it("is refused with the nearest value suggested, nothing written", async () => {
    const result = await run(["my-app", "--features", "pagebuilder", "--yes"], {
      cwd: work,
    });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("Did you mean --features page-builder?");
  });

  it("is refused for a single-value flag too", async () => {
    const result = await run(["my-app", "--host", "vercell", "--yes"], {
      cwd: work,
    });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("Did you mean --host vercel?");
  });

  it("refuses none beside a value", async () => {
    const result = await run(["my-app", "--agents", "none,cursor", "--yes"], {
      cwd: work,
    });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("none");
  });

  it("refuses a language that is not a language code", async () => {
    const result = await run(
      ["my-app", "--features", "languages", "--languages", "French", "--yes"],
      { cwd: work }
    );
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("French");
  });
});
