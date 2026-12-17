/**
 * The integration run's evidence that the project's own tests send no usage
 * data: nothing a test runs may reach Nextly's ingest address.
 *
 * Before the forks start, every process of the run is given the ingest
 * preload (`cli/__tests__/helpers/usage-receiver-preload.mjs`) through
 * `NODE_OPTIONS`, with a file to record strays in: the forks themselves, and
 * every process a test starts that keeps the run's environment (a CLI run, a
 * server). A request to the ingest address is written there and refused, so
 * it never leaves the machine, and at the end the run fails naming each one.
 *
 * A test that sends on purpose names a receiver of its own
 * (`NEXTLY_TEST_USAGE_RECEIVER`), which the preload sends to instead, so its
 * events are its own and not strays.
 *
 * @module __tests__/usage-ingest-guard
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/** The variable the preload records strays to the file it names under. */
export const STRAYS_ENV = "NEXTLY_TEST_USAGE_STRAYS";

const PRELOAD = pathToFileURL(
  fileURLToPath(
    new URL(
      "../cli/__tests__/helpers/usage-receiver-preload.mjs",
      import.meta.url
    )
  )
).href;

/** One request the preload refused: its path and the events it carried. */
export interface Stray {
  pid: number;
  path: string;
  events: string[];
}

/** The strays a file records, one per line. */
export function straysIn(text: string): Stray[] {
  return text
    .split("\n")
    .filter(line => line.trim() !== "")
    .map(line => JSON.parse(line) as Stray);
}

/** What the run says when a test sent usage data. */
export function describeStrays(strays: readonly Stray[]): string {
  return [
    `usage data: ${strays.length} request(s) of this run reached for Nextly's ingest address, which no test may send to. Each was refused:`,
    ...strays.map(
      stray =>
        `  process ${stray.pid}: ${stray.path} (${stray.events.join(", ") || "no events read"})`
    ),
    "A test that sends on purpose names its own receiver with NEXTLY_TEST_USAGE_RECEIVER.",
  ].join("\n");
}

/**
 * Names the strays file and loads the preload into every process of the run,
 * and at teardown fails the run on any request it recorded.
 */
export default function setup(): () => void {
  const dir = mkdtempSync(join(tmpdir(), "nextly-usage-strays-"));
  const file = join(dir, "strays.jsonl");
  // Set before the forks start, so each inherits them.
  process.env[STRAYS_ENV] = file;
  process.env.NODE_OPTIONS = [process.env.NODE_OPTIONS, `--import=${PRELOAD}`]
    .filter(Boolean)
    .join(" ");
  return () => {
    let text = "";
    try {
      text = readFileSync(file, "utf8");
    } catch {
      // Nothing reached for the address, so nothing was written.
    }
    rmSync(dir, { recursive: true, force: true });
    const strays = straysIn(text);
    if (strays.length === 0) return;
    console.error(describeStrays(strays));
    // Vitest reports an error thrown here but keeps its own exit status.
    process.exitCode = 1;
    throw new Error(describeStrays(strays));
  };
}
