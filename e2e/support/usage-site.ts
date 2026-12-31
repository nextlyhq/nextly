/**
 * What the usage-data specs need to watch a site send: a capturing receiver
 * standing in for Nextly's ingest address, the environment of a site run
 * outside any test run (so it may send at all) with its requests sent to
 * that receiver, and a wait for what it sent.
 *
 * A site sends nothing under a test runner or with `CI` set, and a spec's
 * worker runs under both in CI: a server started with the worker's own
 * environment would send nothing whatever it was asked, and a spec that saw
 * nothing arrive would prove nothing. The variables that say so are the
 * usage-data package's own lists, read from its build.
 */
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  startReceiver,
  type Received,
  type Receiver,
} from "../../packages/nextly/src/domains/usage-data/__tests__/usage-receiver";

import { interceptUsageData } from "./usage-strays.mjs";

export { startReceiver, type Received, type Receiver };

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** The usage-data package, from its build: its test-runner markers. */
const telemetry = (await import(
  pathToFileURL(
    path.resolve(HERE, "..", "..", "packages", "telemetry", "dist", "index.mjs")
  ).href
)) as { TEST_RUNNER_MARKERS: readonly string[] };

/** The variables a test runner sets, which keep a site from sending. */
export const TEST_RUN_MARKERS: readonly string[] =
  telemetry.TEST_RUNNER_MARKERS;

/**
 * The variables that keep a site or the CLI from sending: a test run's, CI's
 * (the CLI reads these three), a person's off switches and debug mode.
 */
const KEEPS_QUIET: readonly string[] = [
  ...telemetry.TEST_RUNNER_MARKERS,
  "CI",
  "CONTINUOUS_INTEGRATION",
  "GITHUB_ACTIONS",
  "NEXTLY_TELEMETRY_DISABLED",
  "DO_NOT_TRACK",
  "NEXTLY_TELEMETRY_DEBUG",
];

/**
 * `env` as a process outside any test run has it, its requests to the ingest
 * address sent to `receiver` (through the ingest preload) where one is given.
 */
export function outsideTestRun(
  env: NodeJS.ProcessEnv,
  receiver?: Receiver
): NodeJS.ProcessEnv {
  const kept: NodeJS.ProcessEnv = { ...env };
  for (const name of KEEPS_QUIET) delete kept[name];
  interceptUsageData(kept);
  if (receiver) kept.NEXTLY_TEST_USAGE_RECEIVER = receiver.endpoint;
  return kept;
}

/** The names of the events `receiver` has taken, in order. */
export function eventNames(receiver: Receiver): string[] {
  return receiver.events.map((event: Received) => event.event);
}

/**
 * Wait until `receiver` has taken each of `names`, up to `timeoutMs`; the
 * site sends after its responses, so a page's answer comes first.
 */
export async function eventsArrive(
  receiver: Receiver,
  names: readonly string[],
  timeoutMs: number
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!names.every(name => eventNames(receiver).includes(name))) {
    if (Date.now() > deadline) {
      throw new Error(
        `the site sent ${JSON.stringify(eventNames(receiver))}, not ${JSON.stringify(names)}, within ${timeoutMs} ms`
      );
    }
    await new Promise(resolve => setTimeout(resolve, 250));
  }
}
