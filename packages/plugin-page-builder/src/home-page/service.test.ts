/**
 * Choosing the homepage again where the database ended the choice as a
 * deadlock or a serialization failure: a save of the same page locks the
 * site's address record and the root's claims in the other order, so the
 * database may pick the choice to abort. It runs again, a bounded number of
 * times; any other failure reaches the caller at once.
 */
import { NextlyError } from "@nextlyhq/plugin-sdk";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  rootHolders,
  type Claims,
  type Tx,
} from "../address-claims/claim-store";

import { homePageService, type HomePageDeps } from "./service";

vi.mock("../address-claims/claim-store", () => ({
  claimAddress: vi.fn(async () => undefined),
  committedHolderAt: vi.fn(async () => null),
  lockHolder: vi.fn(async () => undefined),
  releaseClaims: vi.fn(async () => undefined),
  // No page holds the root: clearing it gives nothing up.
  rootHolders: vi.fn(async () => []),
  rootLocalesHeld: vi.fn(async () => []),
}));

/** A deadlock, as a write's transaction reports it. */
const DEADLOCK = NextlyError.conflict({
  reason: "state",
  message: "The operation could not be completed. Please retry.",
  logContext: { dbKind: "deadlock" },
});

/** The service over a transaction failing with `failures`, in turn, first. */
function serviceFailing(failures: unknown[]) {
  const attempts = { count: 0 };
  const pauses: number[] = [];
  const deps: HomePageDeps = {
    claims: {} as Claims,
    pages: "pages",
    locales: () => ["en"],
    defaultLocale: () => "en",
    readPage: async () => null,
    describe: () => async () => "a page",
    withTransaction: async <T>(work: (tx: Tx) => Promise<T>) => {
      attempts.count += 1;
      const failure = failures.shift();
      if (failure !== undefined) throw failure;
      return work({} as Tx);
    },
    retryable: error =>
      NextlyError.is(error) && error.logContext?.dbKind === "deadlock",
    pause: async ms => {
      pauses.push(ms);
    },
  };
  return { service: homePageService(() => deps, "pages"), attempts, pauses };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("choosing the homepage, where the database ends a choice as a deadlock", () => {
  it("runs the choice again, and answers what the new attempt did", async () => {
    const { service, attempts, pauses } = serviceFailing([DEADLOCK]);
    expect(await service.choose(null)).toEqual({ page: null, previous: null });
    expect(attempts.count).toBe(2);
    expect(pauses).toHaveLength(1);
    expect(vi.mocked(rootHolders)).toHaveBeenCalledTimes(1);
  });

  it("gives up after three attempts, with the last attempt's failure", async () => {
    const { service, attempts } = serviceFailing([
      DEADLOCK,
      DEADLOCK,
      DEADLOCK,
    ]);
    await expect(service.choose(null)).rejects.toBe(DEADLOCK);
    expect(attempts.count).toBe(3);
  });

  it("answers any other failure at once", async () => {
    const other = new Error("refused");
    const { service, attempts } = serviceFailing([other]);
    await expect(service.choose(null)).rejects.toBe(other);
    expect(attempts.count).toBe(1);
  });
});
