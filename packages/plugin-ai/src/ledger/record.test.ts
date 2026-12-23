/**
 * A run's ledger row, built from the pipeline's record: exactly the columns
 * that say what ran, what it used, what it cost, who it was for, how it
 * started and how it ended, and nothing a request or an answer held. How a
 * run started is read through one accessor, from the run's request.
 */
import { NextlyError } from "@nextlyhq/plugin-sdk";
import { describe, expect, it } from "vitest";

import type { RunRecord } from "../pipeline/types";

import { isLockConflict, ledgerRowOf } from "./record";
import { newRunId } from "./run-id";
import { noteRunStart, runStartOf, startedByOf } from "./started-by";

const AT = new Date("2026-12-17T10:30:00.000Z");

function record(overrides: Partial<RunRecord> = {}): RunRecord {
  return {
    task: { owner: "@acme/seo", name: "meta-description", version: 3 },
    role: "writer",
    provider: "openai",
    model: "gpt-6.2-sol",
    usage: {
      model: "gpt-6.2-sol",
      tokensIn: 1_200,
      tokensOut: 80,
      estimatedCostMicroUsd: null,
    },
    result: "answered",
    code: null,
    leftOutFields: 2,
    personId: "person-1",
    agentId: null,
    runId: "0190a7f0-0000-7000-8000-000000000003",
    awaitsReview: false,
    suggestionId: null,
    ...overrides,
  };
}

const API_START = { startedBy: "api", jobId: null } as const;

describe("a run's ledger row", () => {
  it("holds exactly what ran, what it used and cost, who for, how it started and how it ended", () => {
    const row = ledgerRowOf(record(), AT, 3_200, API_START);
    // Every column, and no other: no prompt, content, input or answer, and
    // not the error's code or the fields left out either.
    expect(Object.keys(row ?? {}).sort()).toEqual(
      [
        "agentId",
        "at",
        "costMicroUsd",
        "jobId",
        "model",
        "month",
        "personId",
        "provider",
        "result",
        "role",
        "startedBy",
        "taskName",
        "taskOwner",
        "taskVersion",
        "tokensIn",
        "tokensOut",
      ].sort()
    );
    expect(row).toEqual({
      at: AT,
      month: "2026-12",
      taskOwner: "@acme/seo",
      taskName: "meta-description",
      taskVersion: 3,
      provider: "openai",
      model: "gpt-6.2-sol",
      role: "writer",
      tokensIn: 1_200,
      tokensOut: 80,
      costMicroUsd: 3_200,
      personId: "person-1",
      agentId: null,
      startedBy: "api",
      jobId: null,
      result: "kept",
    });
  });

  it("keeps an answered run whose suggestion waits for a person as waiting, and a cached one as cached", () => {
    expect(
      ledgerRowOf(record({ awaitsReview: true }), AT, 0, API_START)?.result
    ).toBe("waiting");
    expect(
      ledgerRowOf(
        record({ result: "cached", awaitsReview: true }),
        AT,
        0,
        API_START
      )?.result
    ).toBe("cached");
  });

  it("keeps an answered run as kept, a cached one as cached and a failed one as failed", () => {
    expect(ledgerRowOf(record(), AT, 0, API_START)?.result).toBe("kept");
    expect(
      ledgerRowOf(record({ result: "cached" }), AT, 0, API_START)?.result
    ).toBe("cached");
    expect(
      ledgerRowOf(
        record({ result: "failed", code: "AI_PROVIDER_FAILED" }),
        AT,
        null,
        API_START
      )?.result
    ).toBe("failed");
  });

  it("has no row for a refused run, which spent nothing", () => {
    expect(
      ledgerRowOf(
        record({ result: "refused", code: "AI_BUDGET_USED_UP" }),
        AT,
        0,
        API_START
      )
    ).toBeNull();
  });

  it("files a run under its UTC month, whatever the server's time zone", () => {
    const lastMinute = new Date("2026-12-31T23:59:59.000Z");
    expect(ledgerRowOf(record(), lastMinute, 0, API_START)?.month).toBe(
      "2026-12"
    );
    const firstMinute = new Date("2027-01-01T00:00:00.000Z");
    expect(ledgerRowOf(record(), firstMinute, 0, API_START)?.month).toBe(
      "2027-01"
    );
  });
});

describe("how a run started", () => {
  it("is the request's, as core recorded it: a bulk job with its id, or no job", () => {
    expect(startedByOf({ startedBy: "bulk", jobId: "job-7" })).toEqual({
      startedBy: "bulk",
      jobId: "job-7",
    });
    expect(startedByOf({ startedBy: "admin", jobId: null })).toEqual({
      startedBy: "admin",
      jobId: null,
    });
  });

  it("is read back for the run that noted it, and for no other", () => {
    const first = {};
    const second = {};
    noteRunStart(first, { startedBy: "agent", jobId: null });
    noteRunStart(second, { startedBy: "bulk", jobId: "job-7" });
    expect(runStartOf(first)).toEqual({ startedBy: "agent", jobId: null });
    expect(runStartOf(second)).toEqual({ startedBy: "bulk", jobId: "job-7" });
  });

  it("is refused as a fault for a run that never noted it, rather than guessed", () => {
    let thrown: unknown;
    try {
      runStartOf({});
    } catch (error) {
      thrown = error;
    }
    expect(NextlyError.is(thrown) ? thrown.logContext : null).toMatchObject({
      reason: "ai-ledger-run-start-not-noted",
    });
  });
});

describe("a ledger write that lost a lock race", () => {
  it("is told by Nextly's kind, or by the database's code, however deep the cause", () => {
    const wrapped = (cause: unknown) => new Error("Failed query", { cause });
    expect(
      isLockConflict(Object.assign(new Error("x"), { kind: "deadlock" }))
    ).toBe(true);
    expect(
      isLockConflict(
        Object.assign(new Error("x"), { kind: "serialization-failure" })
      )
    ).toBe(true);
    expect(
      isLockConflict(wrapped(Object.assign(new Error("x"), { code: "40P01" })))
    ).toBe(true);
    expect(
      isLockConflict(
        wrapped(wrapped(Object.assign(new Error("x"), { errno: 1213 })))
      )
    ).toBe(true);
  });

  it("is not a unique key broken, nor any other failure, which a second try wouldn't mend", () => {
    expect(
      isLockConflict(Object.assign(new Error("x"), { code: "23505" }))
    ).toBe(false);
    expect(isLockConflict(new Error("disk full"))).toBe(false);
    expect(isLockConflict("deadlock")).toBe(false);
  });
});

describe("a new run's id", () => {
  it("is a UUIDv7 that sorts in the order runs were recorded", () => {
    const first = newRunId(Date.UTC(2026, 11, 17, 10, 0, 0));
    const second = newRunId(Date.UTC(2026, 11, 17, 10, 0, 1));
    const v7 =
      /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
    expect(first).toMatch(v7);
    expect(second).toMatch(v7);
    expect(first < second).toBe(true);
    // The time is its first 48 bits.
    expect(first.slice(0, 13)).toBe("01a28371-c100");
  });
});
