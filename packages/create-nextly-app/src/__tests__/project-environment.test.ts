/**
 * The environment a feature's `nextly plugins add` runs in. The CLI lets the
 * process environment win over the project's `.env`, so what the project
 * sets, and every database variable, is left out of what it inherits.
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { projectEnvironment } from "../installers/project-cli";

let project: string;

beforeEach(async () => {
  project = await mkdtemp(path.join(tmpdir(), "nextly-project-env-"));
});

afterEach(async () => {
  await rm(project, { recursive: true, force: true });
});

describe("projectEnvironment", () => {
  it("leaves out what the project's .env sets and every database variable, and keeps the rest", async () => {
    await writeFile(
      path.join(project, ".env"),
      "# A comment\nNEXTLY_SECRET=abc\nexport SITE_NAME = x\n\nNOT A LINE\n"
    );

    const env = await projectEnvironment(project, {
      PATH: "/bin",
      NEXTLY_SECRET: "from-the-shell",
      SITE_NAME: "from-the-shell",
      POSTGRES_URL: "postgres://elsewhere/a",
      POSTGRES_URL_NON_POOLING: "postgres://elsewhere/b",
      HOME: "/home/me",
    });

    expect(env).toEqual({ PATH: "/bin", HOME: "/home/me" });
  });

  it("keeps everything but the database variables where the project has no .env", async () => {
    const env = await projectEnvironment(project, {
      PATH: "/bin",
      DATABASE_URL: "file:./elsewhere.db",
    });

    expect(env).toEqual({ PATH: "/bin" });
  });
});
