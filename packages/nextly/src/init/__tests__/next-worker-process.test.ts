/**
 * A worker `next dev` forks for one job, such as a route's static params,
 * applies no schema at its start: the dev server's own process does, and a
 * worker doing it again took the schema lock the server's saves needed.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { bootApplyEnabled } from "../boot-apply";
import { isNextWorkerProcess } from "../next-worker-process";

const WORKER_ENTRY =
  "/app/node_modules/.pnpm/next@16.4.2_x/node_modules/next/dist/compiled/jest-worker/processChild.js";

describe("a worker Next.js forks for one job", () => {
  it("is told apart by the process's entry", () => {
    expect(isNextWorkerProcess(WORKER_ENTRY)).toBe(true);
    expect(
      isNextWorkerProcess(
        "C:\\app\\node_modules\\next\\dist\\compiled\\jest-worker\\processChild.js"
      )
    ).toBe(true);
    // The dev server itself, a script, and nothing at all are not workers.
    expect(
      isNextWorkerProcess(
        "/app/node_modules/next/dist/server/lib/start-server.js"
      )
    ).toBe(false);
    expect(isNextWorkerProcess("/app/scripts/seed.ts")).toBe(false);
    expect(isNextWorkerProcess(undefined)).toBe(false);
  });
});

describe("applying the schema at a development start", () => {
  const argv = process.argv;
  afterEach(() => {
    process.argv = argv;
    vi.unstubAllEnvs();
  });

  it("is on in the dev server and off in a worker it forks", () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("NEXTLY_DISABLE_BOOT_APPLY", "");
    process.argv = [
      argv[0] ?? "node",
      "/app/node_modules/next/dist/server/lib/start-server.js",
    ];
    expect(bootApplyEnabled()).toBe(true);
    process.argv = [argv[0] ?? "node", WORKER_ENTRY];
    expect(bootApplyEnabled()).toBe(false);
  });
});
