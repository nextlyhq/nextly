/**
 * Unit coverage for the `nextly events` glue. What a report lists and what
 * abandoning does are covered by the dispatch integration suite; here: a dry
 * run of `abandon` opens the database read-only, asks the service for a dry
 * run, names each delivery it would abandon and says nothing changed; a real
 * run connects for writing; the report opens read-only and lists each stuck
 * delivery.
 *
 * @module cli/commands/events.test
 */
import { describe, expect, it, vi } from "vitest";

import type { CommandContext } from "../context";

import { runEventsAbandonCommand, runEventsReportCommand } from "./events";

const stand = vi.hoisted(() => ({
  getCapabilities: () => ({ dialect: "sqlite" }),
  setTableResolver: () => {},
  disconnect: async () => {},
}));

vi.mock("../utils/adapter", () => ({
  validateDatabaseEnv: vi.fn(() => ({
    valid: true,
    dialect: "sqlite",
    databaseUrl: "memory",
  })),
  createCliAdapter: vi.fn(async () => stand),
  // The dry run's read-only open, which answers the same stand-in.
  openCommandAdapter: vi.fn(async () => stand),
  // The report's read-only open.
  openDryRunAdapter: vi.fn(async () => stand),
}));

const abandon = vi.hoisted(() =>
  vi.fn(async () => [
    {
      id: "d-1",
      eventId: "e-1",
      subscriber: "@acme/loyalty:award",
      status: "held",
    },
  ])
);
vi.mock("../../domains/plugin-events/abandon", () => ({
  abandonDurableDeliveries: abandon,
}));

const report = vi.hoisted(() =>
  vi.fn(async () => [
    {
      id: "d-2",
      eventId: "e-2",
      subscriber: "@acme/email:receipt",
      status: "failed",
      attemptCount: 10,
      lastError: "the address is refused",
    },
  ])
);
vi.mock("../../domains/plugin-events/report", () => ({
  reportStuckDeliveries: report,
}));

import {
  createCliAdapter,
  openCommandAdapter,
  openDryRunAdapter,
} from "../utils/adapter";

function fakeContext() {
  const lines: string[] = [];
  const rows: unknown[][] = [];
  const push = (m: string) => lines.push(m);
  const logger = {
    header: vi.fn(),
    info: vi.fn(push),
    warn: vi.fn(push),
    error: vi.fn(push),
    success: vi.fn(push),
    table: vi.fn((_headers: string[], body: unknown[][]) => rows.push(...body)),
    getOptions: () => ({ noColor: true }),
  };
  return { lines, rows, context: { logger } as unknown as CommandContext };
}

describe("nextly events abandon", () => {
  it("a dry run opens read-only, names what it would abandon and changes nothing", async () => {
    vi.mocked(createCliAdapter).mockClear();
    vi.mocked(openCommandAdapter).mockClear();
    abandon.mockClear();
    const { lines, context } = fakeContext();

    await runEventsAbandonCommand(
      undefined,
      { subscriber: "@acme/loyalty:award", dryRun: true },
      context
    );

    expect(openCommandAdapter).toHaveBeenCalledTimes(1);
    expect(createCliAdapter).not.toHaveBeenCalled();
    expect(abandon).toHaveBeenCalledWith(
      stand,
      { deliveryId: undefined, subscriber: "@acme/loyalty:award" },
      { dryRun: true }
    );
    expect(lines).toEqual([
      "Would abandon delivery d-1 to @acme/loyalty:award (held)",
      "Dry run: nothing was changed.",
    ]);
  });

  it("a real run connects for writing and says what it abandoned", async () => {
    vi.mocked(createCliAdapter).mockClear();
    abandon.mockClear();
    const { lines, context } = fakeContext();

    await runEventsAbandonCommand("d-1", {}, context);

    expect(createCliAdapter).toHaveBeenCalledTimes(1);
    expect(abandon).toHaveBeenCalledWith(
      stand,
      { deliveryId: "d-1", subscriber: undefined },
      { dryRun: false }
    );
    expect(lines).toEqual(["Abandoned delivery d-1 to @acme/loyalty:award."]);
  });

  it("a real run that matches nothing says nothing was abandoned", async () => {
    abandon.mockImplementationOnce(async () => []);
    const { lines, context } = fakeContext();

    await runEventsAbandonCommand("d-missing", {}, context);

    expect(lines).toEqual([
      "No open delivery matched that is not being run right now; nothing was abandoned. `nextly events report` lists the deliveries that need an operator.",
    ]);
  });
});

describe("nextly events report", () => {
  it("opens read-only and lists each stuck delivery", async () => {
    vi.mocked(createCliAdapter).mockClear();
    vi.mocked(openCommandAdapter).mockClear();
    vi.mocked(openDryRunAdapter).mockClear();
    const { rows, context } = fakeContext();

    await runEventsReportCommand(context);

    expect(openDryRunAdapter).toHaveBeenCalledTimes(1);
    expect(createCliAdapter).not.toHaveBeenCalled();
    expect(rows).toEqual([
      [
        "d-2",
        "e-2",
        "@acme/email:receipt",
        "failed",
        10,
        "the address is refused",
      ],
    ]);
  });

  it("prints a stored failure as one printable line", async () => {
    report.mockImplementationOnce(async () => [
      {
        id: "d-3",
        eventId: "e-3",
        subscriber: "@acme/email:receipt",
        status: "failed",
        attemptCount: 10,
        // A newline, an OSC title, BEL, an ESC sequence, DEL and a C1 CSI.
        lastError:
          "line one\nline two\u001b]0;title\u0007\u001b[2Jend\u007f\u009b2Jdone",
      },
    ]);
    const { rows, context } = fakeContext();

    await runEventsReportCommand(context);

    const cell = String(rows[0]?.[5]);
    expect(cell).not.toMatch(/[\u0000-\u001f\u007f-\u009f]/);
    expect(cell).toContain("line one line two");
  });

  it("prints a stored failure of a statement without the statement's values", async () => {
    report.mockImplementationOnce(async () => [
      {
        id: "d-4",
        eventId: "e-4",
        subscriber: "@acme/email:receipt",
        status: "failed",
        attemptCount: 1,
        lastError:
          "Failed query: update notes set body = ?\nparams: words of a note",
      },
    ]);
    const { rows, context } = fakeContext();

    await runEventsReportCommand(context);

    expect(rows[0]?.[5]).toBe("Failed query: update notes set body = ?");
  });

  it("a database that is not there fails the report, and is not a dry run", async () => {
    vi.mocked(openDryRunAdapter).mockImplementationOnce(async () => ({
      missing: "the SQLite file ./data.db does not exist",
    }));
    const { lines, context } = fakeContext();

    await expect(runEventsReportCommand(context)).rejects.toMatchObject({
      code: "DATABASE_UNREACHABLE",
    });
    expect(lines.join("\n")).not.toContain("Dry run");
  });
});
