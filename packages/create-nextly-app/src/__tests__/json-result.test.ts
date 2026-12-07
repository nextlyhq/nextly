/**
 * `--json` writes one JSON document to standard output, in the envelope the
 * `nextly` CLI writes for every command, whatever the run's outcome: a run
 * that made its project, one refused before anything was written, and one
 * that failed. Progress and notices go to standard error.
 */
import { readFileSync } from "node:fs";
import { mkdir, readdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { ui } from "./clack-recorder";
import { PINNED, documentOf, run } from "./flags-harness";
import {
  HERMETIC,
  installFakeManagers,
  makeWorkdir,
  removeWorkdir,
} from "./scaffold-harness";

vi.mock("@clack/prompts", async () =>
  (await import("./clack-recorder")).clack()
);
vi.mock("@nextlyhq/telemetry", async () =>
  (await import("./clack-recorder")).telemetry()
);
const connection = vi.hoisted(() => ({
  result: { ok: true } as Record<string, unknown>,
}));
vi.mock("../connection-test", async importOriginal => ({
  ...(await importOriginal<typeof import("../connection-test")>()),
  testConnection: async () => connection.result,
}));

/**
 * The `nextly` CLI's JSON document (`packages/nextly/src/cli/render/
 * json-document.ts`), key for key: every key always present, an absent fact
 * null. That module is in `nextly`, which the installer does not depend on,
 * so its shape is held here, with the installer's own result and its plan
 * checked by the plan's published schema.
 */
// The plan's own published schema, read as the package ships it.
const setupPlanSchema: Record<string, unknown> = JSON.parse(
  readFileSync(
    new URL("../plan/setup-plan.schema.json", import.meta.url),
    "utf8"
  )
);
// Its `$defs` move to the envelope's root, where its `#/$defs/...` refers.
const { $schema: _dialect, $defs: planDefs, ...planSchema } = setupPlanSchema;
const PROBLEM = {
  type: "object",
  additionalProperties: false,
  required: ["code", "message", "cause", "next", "docs"],
  properties: {
    code: { type: "string" },
    message: { type: "string" },
    cause: { type: ["string", "null"] },
    next: { type: ["string", "null"] },
    docs: { type: ["string", "null"] },
  },
};
const ENVELOPE = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  type: "object",
  additionalProperties: false,
  required: [
    "schema",
    "command",
    "nextlyVersion",
    "operation",
    "ok",
    "exitCode",
    "target",
    "actor",
    "result",
    "plan",
    "approval",
    "job",
    "page",
    "errors",
    "warnings",
  ],
  properties: {
    schema: { const: "nextly.project.create/1" },
    command: { type: "string", pattern: "^create-nextly-app( |$)" },
    nextlyVersion: { type: "string" },
    operation: { const: "project.create" },
    ok: { type: "boolean" },
    exitCode: { type: "integer" },
    target: { type: "null" },
    actor: { type: "null" },
    result: {
      oneOf: [
        { type: "null" },
        {
          type: "object",
          additionalProperties: false,
          required: [
            "path",
            "plan",
            "recreate",
            "created",
            "next",
            "usageData",
          ],
          properties: {
            path: { type: "string" },
            plan: planSchema,
            recreate: { type: ["string", "null"] },
            created: { type: ["array", "null"] },
            next: { type: "array", items: { type: "string" } },
            usageData: { enum: ["on", "off"] },
          },
        },
      ],
    },
    plan: { type: "null" },
    approval: { type: "null" },
    job: { type: "null" },
    page: { type: "null" },
    errors: { type: "array", items: PROBLEM },
    warnings: { type: "array", items: PROBLEM },
  },
  $defs: planDefs,
};
const envelope = z.fromJSONSchema(ENVELOPE);

let dir: string;
let work: string;

beforeEach(async () => {
  dir = await makeWorkdir("nextly-json-result-");
  work = path.join(dir, "work");
  await mkdir(work);
  vi.stubEnv("DATABASE_URL", "");
  connection.result = { ok: true, server: "PostgreSQL 17.2", database: "app" };
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await removeWorkdir(dir);
});

/** The one document on stdout, held to the envelope. */
function validDocument(result: Awaited<ReturnType<typeof run>>) {
  const document = documentOf(result);
  const checked = envelope.safeParse(document);
  expect(checked.error).toBeUndefined();
  expect(document.exitCode).toBe(result.code);
  expect(document.ok).toBe(result.code === 0);
  return document;
}

describe("--json", () => {
  it("a run that made its project: the plan, the path and the next steps", async () => {
    const fakes = await installFakeManagers(dir);
    const result = await run(
      ["my-app", "--yes", "--start", "blank", ...PINNED, "--json", ...HERMETIC],
      { cwd: work }
    );
    expect(result.code, result.stderr).toBe(0);
    const document = validDocument(result);
    expect(document.result).toMatchObject({
      path: path.join(work, "my-app"),
      plan: { start: "blank", db: "sqlite" },
      recreate: null,
      created: null,
    });
    expect(document.result?.next).toContain("cd my-app");
    expect(document.result?.next).toContain("pnpm dev");
    expect(document.errors).toEqual([]);
    expect(await readdir(path.join(work, "my-app"))).toContain("package.json");
    expect((await fakes.calls()).length).toBeGreaterThan(0);
  });

  it("a dry run: the plan and its warnings, ok", async () => {
    const result = await run(
      [
        "my-app",
        "--yes",
        "--host",
        "vercel",
        "--db",
        "sqlite",
        "--images",
        "local",
        "--dry-run",
        "--json",
      ],
      { cwd: work }
    );
    expect(result.code, result.stderr).toBe(0);
    const document = validDocument(result);
    expect(document.warnings.map(warning => warning.code)).toEqual([
      "sqlite-on-vercel",
      "local-images-on-vercel",
    ]);
    // Notices and warnings are said on stderr, never mixed into the document.
    expect(result.stderr).toContain("SQLite on Vercel loses data");
  });

  it("a run refused for a missing answer: not ok, the answers named, nothing written", async () => {
    const result = await run(["my-app", "--json"], { cwd: work });
    expect(result.code).toBe(1);
    const document = validDocument(result);
    expect(document.result).toBeNull();
    expect(document.errors).toHaveLength(1);
    expect(document.errors[0]?.code).toBe("missing-answers");
    expect(document.errors[0]?.message).toContain("--start");
    expect(await readdir(work)).toEqual([]);
  });

  it("a run refused for its flags: not ok, the refusal in the document", async () => {
    const result = await run(
      ["my-app", "--yes", "-t", "plugin", "--start", "blank", "--json"],
      { cwd: work }
    );
    expect(result.code).toBe(1);
    const document = validDocument(result);
    expect(document.errors[0]?.code).toBe("invalid-flag");
    expect(document.errors[0]?.message).toContain("--start");
    expect(await readdir(work)).toEqual([]);
  });

  it("a run that failed its connection test: not ok, the cause, nothing written", async () => {
    connection.result = {
      ok: false,
      cause: "unreachable",
      message: "Can't reach the PostgreSQL server at db.internal:5432.",
    };
    const result = await run(
      [
        "my-app",
        "--yes",
        "--db",
        "postgres",
        "--database-url",
        "postgresql://ada:s3cret-pw@db.internal:5432/app",
        "--json",
      ],
      { cwd: work }
    );
    expect(result.code).toBe(1);
    const document = validDocument(result);
    expect(document.errors[0]?.message).toContain("Can't reach");
    expect(await readdir(work)).toEqual([]);
    // The password is never in the document, the command it echoes included.
    expect(result.stdout).not.toContain("s3cret-pw");
    expect(result.stderr).not.toContain("s3cret-pw");
  });

  it("a database that already holds tables is a warning in the document, said once", async () => {
    connection.result = {
      ok: true,
      server: "PostgreSQL 17.2",
      database: "app",
      existingTables: "other",
    };
    const result = await run(
      [
        "my-app",
        "--yes",
        "--db",
        "postgres",
        "--database-url",
        "postgresql://localhost:5432/app",
        "--dry-run",
        "--json",
      ],
      { cwd: work }
    );
    expect(result.code, result.stderr).toBe(0);
    expect(validDocument(result).warnings.map(w => w.code)).toEqual([
      "database-has-tables",
    ]);
    // Said by the connection test, which the prompt layer writes; not again.
    const said = `${result.shown}\n${result.stderr}`;
    expect(said.split("already holds tables").length - 1).toBe(1);
  });

  it("NEXTLY_OUTPUT=json asks for the same document", async () => {
    vi.stubEnv("NEXTLY_OUTPUT", "json");
    const result = await run(["my-app", "--yes", "--dry-run"], { cwd: work });
    expect(result.code, result.stderr).toBe(0);
    expect(validDocument(result).result?.plan.start).toBe("website");
  });

  it("never asks, even on a terminal: a missing answer is refused", async () => {
    const result = await run(["my-app", "--json"], { cwd: work, tty: true });
    expect(result.code).toBe(1);
    expect(validDocument(result).errors[0]?.code).toBe("missing-answers");
  });

  it("adding Nextly to an existing app without --yes is refused, not asked", async () => {
    const app = path.join(dir, "app");
    await mkdir(path.join(app, "src", "app"), { recursive: true });
    await writeFile(
      path.join(app, "package.json"),
      JSON.stringify({
        name: "app",
        dependencies: {
          next: "^16.4.1",
          react: "^19.3.0",
          "react-dom": "^19.3.0",
        },
      })
    );
    const result = await run(
      [".", "--start", "blank", "--db", "sqlite", "--agents", "none", "--json"],
      { cwd: app, tty: true }
    );
    expect(result.code).toBe(1);
    expect(ui.asked).toEqual([]);
    const document = validDocument(result);
    expect(document.errors[0]?.code).toBe("missing-answers");
    expect(document.errors[0]?.message).toContain("--yes (to add Nextly");
  });

  it("an old flag's notice goes to stderr only", async () => {
    const result = await run(
      ["my-app", "--yes", "-t", "blank", "--dry-run", "--json"],
      { cwd: work }
    );
    expect(result.code, result.stderr).toBe(0);
    expect(result.stderr).toContain("--template blank is now --start blank");
    expect(validDocument(result).warnings).toEqual([]);
  });
});
