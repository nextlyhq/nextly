import { describe, expect, it } from "vitest";

import { SUPERSEDED_REASON, gateVerdict, parseDeferred, skipIsAcceptable } from "./ci-gate.mjs";

const ok = (name = "ci") => ({ [name]: { result: "success" } });

describe("skipIsAcceptable", () => {
  it("is true only when the workflow said the commit is inert", () => {
    expect(skipIsAcceptable("true")).toBe(true);
  });

  it("is not true for a run a newer push superseded: that is a refusal of its own", () => {
    // A superseded run tested nothing, and the newer run may be superseded too.
    expect(skipIsAcceptable("false", "true")).toBe(false);
  });

  it("is false for everything else, including an unset flag", () => {
    // 🔴 Reading a skipped job as a pass is how a gate stops gating, so the
    // TWO reasons it is allowed have to be stated by the workflow rather than
    // inferred here. An absent flag is not that statement, for either.
    for (const value of [undefined, "", "false", "TRUE", "1"]) {
      expect(skipIsAcceptable(value)).toBe(false);
    }
  });
});

describe("gateVerdict", () => {
  it("passes when every job succeeded", () => {
    expect(gateVerdict({ ...ok("ci"), ...ok("unit") }, "false")).toEqual({
      ok: true,
      reasons: [],
    });
  });

  it("fails on a failed job, and names it", () => {
    const verdict = gateVerdict(
      { ...ok("ci"), unit: { result: "failure" } },
      "false"
    );
    expect(verdict.ok).toBe(false);
    expect(verdict.reasons).toEqual(["unit reported failure."]);
  });

  it("fails on a cancelled job", () => {
    // A cancelled job verified nothing, and a run cancelled midway is exactly
    // when a gate is most tempting to wave through.
    expect(gateVerdict({ unit: { result: "cancelled" } }, "false").ok).toBe(false);
  });

  it("fails on a skipped job when the commit is not inert", () => {
    const verdict = gateVerdict({ unit: { result: "skipped" } }, "false");
    expect(verdict.ok).toBe(false);
    expect(verdict.reasons[0]).toContain("did not run");
  });

  it("refuses a run a newer push to main superseded, with that reason alone", () => {
    // Its jobs all skipped and nothing tested the commit, so the gate must not
    // read as passing to GitHub or to anything reading the commit's checks;
    // the catch-up run tests main's newest commit instead.
    for (const inert of ["false", "true"]) {
      const verdict = gateVerdict({ ci: { result: "skipped" }, unit: { result: "skipped" } }, inert, "true");
      expect(verdict).toEqual({ ok: false, reasons: [SUPERSEDED_REASON] });
    }
  });

  it("refuses a skipped job when the commit is not inert, and says why", () => {
    const verdict = gateVerdict({ ci: { result: "skipped" } }, "false", "false");

    expect(verdict.ok).toBe(false);
    expect(verdict.reasons[0]).toMatch(/not inert/);
  });

  it("passes a skipped job only when the commit is inert", () => {
    // The one legitimate skip: `changes` decided the commit cannot affect
    // anything these jobs would have verified. Without this the branch could
    // never merge a docs-only change, because a required check that never
    // reports blocks for ever.
    expect(gateVerdict({ unit: { result: "skipped" } }, "true").ok).toBe(true);
  });

  it("refuses to pass when it depends on nothing", () => {
    // 🔴 The shape a mistyped `needs:` produces. A gate that needs nothing
    // agrees with everything, which is the failure it exists to prevent
    // wearing a green tick.
    const verdict = gateVerdict({}, "true");
    expect(verdict.ok).toBe(false);
    expect(verdict.reasons[0]).toContain("nothing to report");
  });

  it("refuses a result it does not recognise", () => {
    // The set of outcomes belongs to GitHub, not to this. A new one is not
    // assumed to be good news.
    const verdict = gateVerdict({ unit: { result: "neutral" } }, "false");
    expect(verdict.ok).toBe(false);
    expect(verdict.reasons[0]).toContain("does not know");
  });

  it("refuses a job with no result at all", () => {
    expect(gateVerdict({ unit: {} }, "false").ok).toBe(false);
  });

  describe("on a draft pull request", () => {
    const deferred = { draft: "true", deferredOnDraft: ["e2e-postgres", "e2e-mysql"] };
    const draftRun = {
      ...ok("ci"),
      "e2e-postgres": { result: "skipped" },
      "e2e-mysql": { result: "skipped" },
    };

    it("passes the browser jobs it names as skipped, since they run once a draft is ready", () => {
      expect(gateVerdict(draftRun, "false", "false", deferred)).toEqual({ ok: true, reasons: [] });
    });

    it("refuses any other skipped job, as on a ready pull request", () => {
      const verdict = gateVerdict({ ...draftRun, ci: { result: "skipped" } }, "false", "false", deferred);
      expect(verdict.ok).toBe(false);
      expect(verdict.reasons).toEqual([expect.stringMatching(/^ci was skipped/)]);
    });

    it("still fails a named job that ran and failed", () => {
      const verdict = gateVerdict({ ...draftRun, "e2e-mysql": { result: "failure" } }, "false", "false", deferred);
      expect(verdict.reasons).toEqual(["e2e-mysql reported failure."]);
    });

    it("refuses the same skips off a draft, or with no draft flag at all", () => {
      // A ready pull request runs the browser jobs, so a skip there tested nothing.
      for (const draft of ["false", "", undefined, "TRUE"]) {
        const verdict = gateVerdict(draftRun, "false", "false", { draft, deferredOnDraft: deferred.deferredOnDraft });
        expect(verdict.ok, String(draft)).toBe(false);
        expect(verdict.reasons).toHaveLength(2);
      }
    });

    it("refuses a deferred name the gate does not need, on a draft and off one", () => {
      // The list and `needs:` drifting apart fails every run, so it cannot wait for a draft to surface.
      for (const draft of ["true", "false"]) {
        const verdict = gateVerdict(ok("ci"), "false", "false", { draft, deferredOnDraft: ["e2e-sqlite"] });
        expect(verdict.ok, draft).toBe(false);
        expect(verdict.reasons[0]).toMatch(/names e2e-sqlite, which this gate does not need/);
      }
    });

    it("does not pass a superseded run, draft or not", () => {
      expect(gateVerdict(draftRun, "false", "true", deferred)).toEqual({ ok: false, reasons: [SUPERSEDED_REASON] });
    });
  });

  it("reads the workflow's list as job ids separated by whitespace", () => {
    expect(parseDeferred(" e2e-postgres\ne2e-mysql  ")).toEqual(["e2e-postgres", "e2e-mysql"]);
    expect(parseDeferred(undefined)).toEqual([]);
  });

  it("names every failing job, not just the first", () => {
    const verdict = gateVerdict(
      { a: { result: "failure" }, b: { result: "cancelled" }, c: { result: "success" } },
      "false"
    );
    expect(verdict.reasons).toHaveLength(2);
  });
});
