/**
 * The one JSON document a run writes under `--json`: every field the envelope names, always
 * present, an absent fact null; the result's shape named from the operation's ID and version; and
 * each error and warning in the CLI's error shape, a failure included.
 */
import { describe, expect, it } from "vitest";

import { NextlyError } from "../../../errors/nextly-error";
import { readOperation } from "../../../operations/__tests__/fixtures";
import { getCoreVersion } from "../../../plugins/core-version";
import { CliError } from "../../errors/cli-error";
import { cliErrorDocsUrl } from "../../errors/registry";
import {
  documentOf,
  documentProblemOf,
  documentSchemaOf,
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
      result: { items: [{ id: "128" }] },
      plan: null,
      approval: null,
      job: null,
      page: null,
      errors: [],
      warnings: [],
    });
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

  it("carries what the run reports of its target, actor, plan, approval, job and page", () => {
    const document = documentOf({
      operation: LIST,
      command: COMMAND,
      outcome: {
        exitCode: 5,
        result: null,
        target: { door: "local", database: "sqlite ./data/nextly.db" },
        actor: { person: "A person" },
        plan: { id: "plan-1" },
        approval: { id: "ap-1", state: "waiting" },
        job: { id: "job-1", state: "running" },
        page: { total: 2, limit: 20, next: null, truncated: false },
      },
    });

    expect(document).toMatchObject({
      target: { door: "local", database: "sqlite ./data/nextly.db" },
      actor: { person: "A person" },
      plan: { id: "plan-1" },
      approval: { id: "ap-1", state: "waiting" },
      job: { id: "job-1", state: "running" },
      page: { total: 2, limit: 20, next: null, truncated: false },
    });
  });
});
