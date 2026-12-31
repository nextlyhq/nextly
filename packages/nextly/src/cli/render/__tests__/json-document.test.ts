/**
 * The one JSON document a run writes under `--json`: every field the envelope names, always
 * present, an absent fact null; the result's shape named from the operation's ID and version;
 * whether the person declined the run at the terminal; and each error and warning in the CLI's
 * error shape, a failure included.
 */
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { NextlyError } from "../../../errors/nextly-error";
import { readOperation } from "../../../operations/__tests__/fixtures";
import { getCoreVersion } from "../../../plugins/core-version";
import { CliError } from "../../errors/cli-error";
import { databaseTarget } from "../../database-target";
import { cliErrorDocsUrl } from "../../errors/registry";
import {
  documentOf,
  documentProblemOf,
  documentSchemaOf,
  documentTargetOf,
} from "../json-document";

const LIST = readOperation();
const COMMAND = ["posts", "list"];

const notFound = new CliError("CONFIG_NOT_FOUND", {
  what: "No nextly.config.ts was found.",
  why: "The folder has none.",
  next: "Run the command in your project's folder.",
});

describe("documentSchemaOf", () => {
  it("names the result's shape from the operation's ID and version", () => {
    expect(documentSchemaOf(LIST)).toBe("nextly.posts.list/1");
    expect(documentSchemaOf({ id: "migrations.create", version: 3 })).toBe(
      "nextly.migrations.create/3"
    );
  });
});

describe("documentProblemOf", () => {
  it("is the CLI error's code, message, cause, next action and docs link", () => {
    expect(documentProblemOf(notFound)).toEqual({
      code: "CONFIG_NOT_FOUND",
      message: "No nextly.config.ts was found.",
      cause: "The folder has none.",
      next: "Run the command in your project's folder.",
      docs: cliErrorDocsUrl("CONFIG_NOT_FOUND"),
    });
  });

  it("reads anything thrown as the CLI reads it, an unexpected error with its docs link", () => {
    const problem = documentProblemOf(new Error("boom"));
    expect(problem.code).toBe("UNEXPECTED_ERROR");
    expect(problem.docs).toBe(cliErrorDocsUrl("UNEXPECTED_ERROR"));
    expect(problem.message.length).toBeGreaterThan(0);
  });

  it("never carries a NextlyError's log context", () => {
    const problem = documentProblemOf(
      NextlyError.internal({ logContext: { password: "s3cret-value" } })
    );
    expect(JSON.stringify(problem)).not.toContain("s3cret-value");
  });
});

describe("documentOf", () => {
  it("holds every field, an absent fact null", () => {
    const document = documentOf({
      operation: LIST,
      command: COMMAND,
      outcome: { exitCode: 0, result: { items: [{ id: "128" }] } },
    });

    expect(document).toEqual({
      schema: "nextly.posts.list/1",
      command: "posts list",
      nextlyVersion: getCoreVersion(),
      operation: "posts.list",
      ok: true,
      exitCode: 0,
      target: null,
      actor: null,
      environment: null,
      held: null,
      result: { items: [{ id: "128" }] },
      plan: null,
      approval: null,
      job: null,
      page: null,
      declined: false,
      errors: [],
      warnings: [],
    });
  });

  it("says a run the person declined at the terminal was declined, and a failed one was not", () => {
    const declined = documentOf({
      operation: LIST,
      command: COMMAND,
      outcome: {
        exitCode: 2,
        result: null,
        errors: [notFound],
        declined: true,
      },
    });
    const failed = documentOf({
      operation: LIST,
      command: COMMAND,
      outcome: { exitCode: 2, result: null, errors: [notFound] },
    });
    // Both end 2 and not ok: only `declined` tells them apart.
    expect([declined.ok, declined.exitCode, declined.declined]).toEqual([
      false,
      2,
      true,
    ]);
    expect([failed.ok, failed.exitCode, failed.declined]).toEqual([
      false,
      2,
      false,
    ]);
  });

  it("is ok only when the run ended 0: a check's findings and a wait for approval are not", () => {
    const at = (exitCode: number) =>
      documentOf({
        operation: LIST,
        command: COMMAND,
        outcome: { exitCode, result: null },
      }).ok;
    expect(at(0)).toBe(true);
    expect(at(1)).toBe(false);
    expect(at(2)).toBe(false);
    expect(at(5)).toBe(false);
  });

  it("carries a failure's errors and the warnings in the error shape", () => {
    const document = documentOf({
      operation: LIST,
      command: COMMAND,
      outcome: {
        exitCode: 1,
        result: null,
        errors: [notFound],
        warnings: [new Error("slow")],
      },
    });

    expect(document.ok).toBe(false);
    expect(document.exitCode).toBe(1);
    expect(document.result).toBeNull();
    expect(document.errors).toEqual([documentProblemOf(notFound)]);
    expect(document.warnings.map(each => each.code)).toEqual([
      "UNEXPECTED_ERROR",
    ]);
  });

  it("carries what the run reports of its target, actor, environment, held state, plan, approval, job and page", () => {
    const reported = {
      target: {
        door: "local",
        database: "./data/nextly.db · SQLite",
        place: "local",
      },
      actor: { person: "A person", agent: "claude" },
      environment: "staging",
      held: true,
      plan: {
        id: "plan-1",
        fingerprint: "fp-1",
        level: "change",
        steps: ["Publish post 128"],
      },
      job: { id: "job-1", state: "running", progress: 0.5 },
      page: { total: 2, limit: 20, next: null, truncated: false },
    } as const;
    const document = documentOf({
      operation: LIST,
      command: COMMAND,
      outcome: { exitCode: 0, result: null, ...reported },
    });

    expect(document).toMatchObject(reported);
  });

  it("waiting for a person's approval: exit 5, not ok, with the request's ID, link, expiry and state", () => {
    const approval = {
      id: "ap-1",
      link: "https://shop.example/admin/approvals/ap-1",
      expiresAt: "2026-12-04T09:00:00.000Z",
      state: "waiting",
    } as const;
    const document = documentOf({
      operation: LIST,
      command: COMMAND,
      outcome: { exitCode: 5, result: null, approval },
    });

    expect(document.ok).toBe(false);
    expect(document.exitCode).toBe(5);
    expect(document.approval).toEqual(approval);
    expect(document.errors).toEqual([]);
  });
});

describe("documentTargetOf", () => {
  it("names a server database by host, port and name, never its user, password or parameters", () => {
    const target = documentTargetOf(
      "local",
      databaseTarget({
        url: "postgres://shop_user:s3cret-pass@db.internal:5432/shop?sslmode=require",
        folder: "/srv/app",
      })
    );
    const written = JSON.stringify(
      documentOf({
        operation: LIST,
        command: COMMAND,
        outcome: { exitCode: 0, result: null, target },
      })
    );

    expect(target).toEqual({
      door: "local",
      database: "db.internal:5432/shop · PostgreSQL",
      place: "live",
    });
    for (const secret of ["s3cret-pass", "shop_user", "sslmode"]) {
      expect(written).not.toContain(secret);
    }
  });

  it("names a SQLite file by its path, on this machine", () => {
    expect(
      documentTargetOf(
        "local",
        databaseTarget({ url: "file:./data/nextly.db", folder: "/srv/app" })
      )
    ).toEqual({
      door: "local",
      // The file's full path on this system: a drive letter and backslashes on Windows.
      database: `${resolve("/srv/app", "data", "nextly.db")} · SQLite`,
      place: "local",
    });
  });

  it("gives the door alone where no database is named or known", () => {
    expect(documentTargetOf("site", undefined)).toEqual({ door: "site" });
    expect(
      documentTargetOf(
        "local",
        databaseTarget({ url: undefined, folder: "/srv/app" })
      )
    ).toEqual({ door: "local" });
  });
});
