/**
 * The guards a start's own writes go through skip them in a plan-only start and make them in a
 * full one, each watched through a write it is handed. With
 * `plan-only-start-writes-nothing.test.ts`, which holds every such write in `registerServicesOnce`
 * to one of these guards, this is what makes a plan-only start write nothing of its own.
 *
 * What separates a correct guard from a plausible broken one: one that runs the write whatever the
 * mode, and one turned the wrong way, skipping the full start's write and making the plan-only
 * one's. Each case reads both modes, so either break fails it.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  followsWorkflowsAtStart,
  migrateAtStart,
  stepsUnlessPlanOnly,
  unlessPlanOnly,
} from "../registration-mode";

const PLAN_ONLY = { planOnly: true } as const;
const FULL = { planOnly: false } as const;

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("a start's own writes", () => {
  it("are run by unlessPlanOnly in a full start, and not in a plan-only one", async () => {
    const write = vi.fn(() => Promise.resolve());
    await unlessPlanOnly(PLAN_ONLY, write);
    expect(write).not.toHaveBeenCalled();
    await unlessPlanOnly(FULL, write);
    expect(write).toHaveBeenCalledTimes(1);
  });

  it("are the steps stepsUnlessPlanOnly gives in a full start, and none in a plan-only one", () => {
    const steps = [() => "reseal", () => "token"];
    expect(stepsUnlessPlanOnly(PLAN_ONLY, steps)).toEqual([]);
    expect(stepsUnlessPlanOnly(FULL, steps)).toBe(steps);
  });

  it("migrate at start in a full start only", async () => {
    const migrate = vi.fn(() => Promise.resolve(true));
    expect(await migrateAtStart(PLAN_ONLY, migrate)).toBe(false);
    expect(migrate).not.toHaveBeenCalled();
    expect(await migrateAtStart(FULL, migrate)).toBe(true);
    expect(migrate).toHaveBeenCalledTimes(1);
  });

  it("follow the workflows in a full start only, in development and after migrations at start", () => {
    vi.stubEnv("NODE_ENV", "development");
    expect(followsWorkflowsAtStart(PLAN_ONLY, false)).toBe(false);
    expect(followsWorkflowsAtStart(PLAN_ONLY, true)).toBe(false);
    expect(followsWorkflowsAtStart(FULL, false)).toBe(true);
    vi.stubEnv("NODE_ENV", "production");
    expect(followsWorkflowsAtStart(FULL, false)).toBe(false);
    expect(followsWorkflowsAtStart(FULL, true)).toBe(true);
    expect(followsWorkflowsAtStart(PLAN_ONLY, true)).toBe(false);
  });
});
