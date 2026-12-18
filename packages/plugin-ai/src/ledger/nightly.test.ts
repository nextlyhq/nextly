/**
 * The nightly job's input, as the pass before queued it: where the alerts
 * catch-up carries on, read as outside input, and anything else read as no
 * cursor, which starts the catch-up from the first budget.
 */
import { describe, expect, it } from "vitest";

import { alertsFrom } from "./nightly";

const TASK = `task:${"ab".repeat(32)}`;

describe("the nightly job's input", () => {
  it("hands on the cursor the pass before queued", () => {
    for (const after of [
      null,
      "site",
      "person:0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b",
      TASK,
    ]) {
      expect(alertsFrom({ alerts: { month: "2026-12", after } })).toEqual({
        month: "2026-12",
        after,
      });
    }
  });

  it("reads no cursor from an input that isn't one", () => {
    for (const input of [
      null,
      undefined,
      "site",
      { alerts: null },
      { alerts: { month: "2026-13", after: "site" } },
      { alerts: { month: "2026-12", after: "everyone" } },
      { alerts: { month: "2026-12", after: "task:not-a-digest" } },
      { alerts: { month: "2026-12", after: "person:has a space" } },
      { alerts: { month: "2026-12" } },
    ]) {
      expect(alertsFrom(input)).toBeNull();
    }
  });
});
