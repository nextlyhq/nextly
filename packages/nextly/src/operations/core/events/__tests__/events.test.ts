/**
 * Unit coverage for `nextly events list` and `nextly events abandon`, the operations. What the
 * list holds and what abandoning does are covered by the dispatch integration suite; here: an
 * abandon's plan asks the service for a dry run and names each delivery it would abandon; its run
 * abandons for real and says what it abandoned, or that nothing matched; the list reads every
 * stuck delivery, pages it, and prints each as one printable line in a table with a count.
 *
 * Each is called as the run path calls it, on a site handed its database (`siteDatabase`); the
 * run path's own steps, and the text a run prints, are covered through the program in
 * `events-cli.test.ts`.
 *
 * @module operations/core/events/__tests__/events.test
 */
import { describe, expect, it, vi } from "vitest";

import type { OperationRunContext } from "../../../definition";
import { EVENTS_OPERATIONS } from "../index";

const stand = vi.hoisted(() => ({ name: "the site's database" }));

vi.mock("../../site-database", () => ({ siteDatabase: () => stand }));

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
vi.mock("../../../../domains/plugin-events/abandon", () => ({
  abandonDurableDeliveries: abandon,
}));

const report = vi.hoisted(() =>
  vi.fn(
    async (): Promise<
      {
        id: string;
        eventId: string;
        subscriber: string;
        status: string;
        attemptCount: number;
        lastError: string | null;
      }[]
    > => [
      {
        id: "d-2",
        eventId: "e-2",
        subscriber: "@acme/email:receipt",
        status: "failed",
        attemptCount: 10,
        lastError: "the address is refused",
      },
    ]
  )
);
vi.mock("../../../../domains/plugin-events/report", () => ({
  reportStuckDeliveries: report,
}));

/** The operation the list holds as `id`. */
function operation(id: string) {
  const found = EVENTS_OPERATIONS.find(op => op.id === id);
  if (found === undefined) throw new Error(`no operation ${id}`);
  return found;
}

/** A run on the person's machine, handed the site. */
const CONTEXT = {
  door: "local",
  access: { kind: "person", person: { id: "u-1", name: "Sara" } },
  site: { nextly: {} },
  plan: null,
} as unknown as OperationRunContext;

const STYLE = { color: false, again: ["events", "list"] };

describe("nextly events abandon", () => {
  const op = operation("events.abandon");

  it("plans with a dry run of the service, naming what it would abandon", async () => {
    abandon.mockClear();
    const plan = await op.plan?.(CONTEXT, {
      subscriber: "@acme/loyalty:award",
    });
    expect(abandon).toHaveBeenCalledWith(
      stand,
      { deliveryId: undefined, subscriber: "@acme/loyalty:award" },
      { dryRun: true }
    );
    expect(plan?.steps).toEqual([
      "Abandon delivery d-1 to @acme/loyalty:award (held)",
    ]);
  });

  it("a run abandons for real and says what it abandoned", async () => {
    abandon.mockClear();
    const result = await op.run(CONTEXT, { deliveryId: "d-1" });
    expect(abandon).toHaveBeenCalledWith(stand, {
      deliveryId: "d-1",
      subscriber: undefined,
    });
    expect(op.text?.(result, STYLE)).toEqual([
      "Abandoned delivery d-1 to @acme/loyalty:award.",
    ]);
  });

  it("a run that matches nothing says nothing was abandoned", async () => {
    abandon.mockImplementationOnce(async () => []);
    const result = await op.run(CONTEXT, { deliveryId: "d-missing" });
    expect(op.text?.(result, STYLE)).toEqual([
      "No open delivery matched that is not being run right now; nothing was abandoned. `nextly events list` lists the deliveries that need an operator.",
    ]);
  });
});

describe("nextly events list", () => {
  const op = operation("events.list");

  it("lists each stuck delivery in a table with a count", async () => {
    const result = await op.run(CONTEXT, {});
    expect(result).toEqual({
      items: [
        {
          id: "d-2",
          eventId: "e-2",
          subscriber: "@acme/email:receipt",
          status: "failed",
          attemptCount: 10,
          lastError: "the address is refused",
        },
      ],
      total: 1,
      next: null,
    });
    const lines = op.text?.(result, STYLE) ?? [];
    expect(lines[0]).toMatch(
      /^Delivery +Event +Subscriber +Status +Attempts +Last error$/
    );
    expect(lines[2]).toMatch(
      /^d-2 +e-2 +@acme\/email:receipt +failed +10 +the address is refused$/
    );
    expect(lines[3]).toBe("1 of 1.");
  });

  it("says plainly when nothing needs an operator", async () => {
    report.mockImplementationOnce(async () => []);
    const result = await op.run(CONTEXT, {});
    expect(op.text?.(result, STYLE)).toEqual([
      "No delivery is held or out of attempts.",
    ]);
  });

  it("pages: --limit stops early and names the next page, --after goes on from there", async () => {
    const rows = ["d-1", "d-2", "d-3"].map(id => ({
      id,
      eventId: `e-${id}`,
      subscriber: "@acme/email:receipt",
      status: "held",
      attemptCount: 1,
      lastError: null,
    }));
    report.mockImplementationOnce(async () => rows);
    const first = await op.run(CONTEXT, { limit: 2, fields: ["id"] });
    expect(first).toEqual({
      items: [{ id: "d-1" }, { id: "d-2" }],
      total: 3,
      next: "d-2",
    });
    expect(op.text?.(first, STYLE)).toContain(
      "2 of 3. Next page: nextly events list --after d-2"
    );
    report.mockImplementationOnce(async () => rows);
    const rest = await op.run(CONTEXT, {
      limit: 2,
      after: "d-2",
      fields: ["id"],
    });
    expect(rest).toEqual({ items: [{ id: "d-3" }], total: 3, next: null });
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
    const result = await op.run(CONTEXT, {});
    const row = op.text?.(result, STYLE)[2] ?? "";
    expect(row).not.toMatch(/[\u0000-\u001f\u007f-\u009f]/);
    expect(row).toContain("line one line two");
  });
});
