/**
 * A call the boundary opens by name answers only the core operations named
 * for it: the settings change's `settings.update`, the export's
 * `activity.export`, the test send's `email.sendTest`. Each of those
 * operations declares a rule the call alone does not hold (a sign-in
 * setting's change is critical; the export runs only on this machine), so any
 * other operation reaching the call would go round it.
 *
 * What separates the scoping from a plausible broken one: a list of calls with
 * no notion of who calls (a plugin's operation, or an unrelated core one,
 * would reach the export and the settings change), and one that checks the ID
 * but not that the operation is core's own (a plugin registering
 * `settings.set` under its name would pass).
 */
import { describe, expect, it, vi } from "vitest";

import type { OperationSite } from "../../definition";
import { boundedSite } from "../site-boundary";

/** A stand-in for the Direct API: each named call answers that it ran. */
function siteOf() {
  const calls = {
    settingsGet: vi.fn(() => Promise.resolve({})),
    settingsUpdate: vi.fn(() => Promise.resolve({ item: {} })),
    activityExport: vi.fn(() =>
      Promise.resolve({ format: "csv", content: "" })
    ),
    sendTest: vi.fn(() => Promise.resolve({ success: true, to: "a@x" })),
  };
  const nextly = {
    settings: { get: calls.settingsGet, update: calls.settingsUpdate },
    activity: { export: calls.activityExport },
    email: { sendTest: calls.sendTest },
  };
  return { site: { nextly } as unknown as OperationSite, calls };
}

/** The handle as the run path makes it for `operation`, run by a person. */
function handleFor(operation: { id: string; core: boolean }) {
  const { site, calls } = siteOf();
  const handle = boundedSite(site, {
    phase: "run",
    operation,
    access: { kind: "person", person: { id: "ada", name: "Ada" } },
  });
  const nextly = handle.site.nextly as unknown as {
    settings: {
      update(args: unknown): Promise<unknown>;
      get(): Promise<unknown>;
    };
    activity: { export(args: unknown): Promise<unknown> };
    email: { sendTest(args: unknown): Promise<unknown> };
  };
  return { nextly, calls };
}

/** Calls `make` and answers the code it was refused with, or "answered". */
async function outcomeOf(make: () => Promise<unknown>): Promise<string> {
  try {
    await make();
    return "answered";
  } catch (error) {
    return String((error as { code?: unknown }).code);
  }
}

describe("a call opened by name", () => {
  it("answers the core operation named for it (control)", async () => {
    const asSet = handleFor({ id: "settings.set", core: true });
    expect(
      await outcomeOf(() => asSet.nextly.settings.update({ data: {} }))
    ).toBe("answered");
    const asExport = handleFor({ id: "activity.export", core: true });
    expect(
      await outcomeOf(() => asExport.nextly.activity.export({ format: "csv" }))
    ).toBe("answered");
    expect(asSet.calls.settingsUpdate).toHaveBeenCalledTimes(1);
    expect(asExport.calls.activityExport).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["a plugin's operation", { id: "acme.sync", core: false }],
    ["an unrelated core operation", { id: "jobs.list", core: true }],
    [
      "a plugin's operation under a core operation's ID",
      { id: "settings.set", core: false },
    ],
  ])("refuses %s, the call never made", async (_name, operation) => {
    const { nextly, calls } = handleFor(operation);
    expect(await outcomeOf(() => nextly.settings.update({ data: {} }))).toBe(
      "FORBIDDEN"
    );
    expect(
      await outcomeOf(() => nextly.activity.export({ format: "csv" }))
    ).toBe("FORBIDDEN");
    expect(await outcomeOf(() => nextly.email.sendTest({}))).toBe("FORBIDDEN");
    expect(calls.settingsUpdate).not.toHaveBeenCalled();
    expect(calls.activityExport).not.toHaveBeenCalled();
    expect(calls.sendTest).not.toHaveBeenCalled();
  });

  it("opens the settings read to the settings change too, which plans with it, and not its write to the read", async () => {
    const asGet = handleFor({ id: "settings.get", core: true });
    expect(await outcomeOf(() => asGet.nextly.settings.get())).toBe("answered");
    expect(
      await outcomeOf(() => asGet.nextly.settings.update({ data: {} }))
    ).toBe("FORBIDDEN");
    const asSet = handleFor({ id: "settings.set", core: true });
    expect(await outcomeOf(() => asSet.nextly.settings.get())).toBe("answered");
  });
});
