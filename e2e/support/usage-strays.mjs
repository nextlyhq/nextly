// The end-to-end run's evidence that a site under test sends no usage data
// where its rules say it may not: every process of the run loads the ingest
// preload (packages/nextly/src/cli/__tests__/helpers/usage-receiver-preload.mjs),
// which records each request to Nextly's ingest address in one file and
// refuses it, so nothing a run makes ever leaves the machine.
//
// A site sends nothing with `CI` set, so a request recorded in a CI run
// fails it (the usage-data package's own test-run rule decides, read from
// its build). On a contributor's machine the suite's `next dev` server is a
// site like any other and may send; its requests are still refused and
// recorded, and the run says how many, but they fail nothing. A spec that
// sends on purpose gives its own server a receiver of its own
// (NEXTLY_TEST_USAGE_RECEIVER), which the preload sends to instead.
import { readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** The preload, as `--import` takes it. */
const USAGE_PRELOAD = pathToFileURL(
  path.resolve(
    HERE,
    "..",
    "..",
    "packages",
    "nextly",
    "src",
    "cli",
    "__tests__",
    "helpers",
    "usage-receiver-preload.mjs"
  )
).href;

/** The variable naming the file strays are recorded in. */
export const STRAYS_ENV = "NEXTLY_TEST_USAGE_STRAYS";

/**
 * Give this process, and so every process the run starts from it (the
 * suite's server, a spec's own server, a CLI run), the preload and one strays
 * file for the run. The config calls it in the run's first process; its test
 * workers load the config again with the variables already set, and keep
 * them.
 */
export function interceptUsageData(env = process.env) {
  if (!env[STRAYS_ENV]) {
    env[STRAYS_ENV] = path.join(
      tmpdir(),
      `nextly-e2e-usage-strays-${process.pid}-${Date.now()}.jsonl`
    );
  }
  const flag = `--import=${USAGE_PRELOAD}`;
  const current = env.NODE_OPTIONS ?? "";
  const nodeOptions = current.includes(flag)
    ? current
    : [current, flag].filter(Boolean).join(" ");
  env.NODE_OPTIONS = nodeOptions;
  return { file: String(env[STRAYS_ENV]), nodeOptions };
}

/** The requests the run's file records, one per line. */
function readStrays(file) {
  let text = "";
  try {
    text = readFileSync(file, "utf8");
  } catch {
    // Nothing reached for the address, so nothing was written.
  }
  return text
    .split("\n")
    .filter(line => line.trim() !== "")
    .map(line => JSON.parse(line));
}

/** The usage-data package's own answer to whether a site's process is a test run. */
async function siteTestRun(env) {
  const telemetry = pathToFileURL(
    path.resolve(HERE, "..", "..", "packages", "telemetry", "dist", "index.mjs")
  ).href;
  return (await import(telemetry)).siteTestRun(env);
}

/**
 * At the end of the run: the strays, said; a failure where the run itself is
 * a test run by the site's own rule (`CI` set), since a site sends nothing
 * there; and the file removed.
 */
export async function judgeStrays(file, env = process.env) {
  const strays = readStrays(file);
  rmSync(file, { force: true });
  if (strays.length === 0) {
    // Said either way, so a run's log shows the check ran and found nothing.
    console.log(
      "usage data: no request of this run reached for Nextly's ingest address."
    );
    return;
  }
  const lines = strays.map(
    stray =>
      `  process ${stray.pid}: ${stray.path} (${stray.events.join(", ") || "no events read"})`
  );
  const testRun = await siteTestRun(env);
  const text = [
    `usage data: ${strays.length} request(s) of this run reached for Nextly's ingest address, each refused:`,
    ...lines,
  ].join("\n");
  if (testRun !== null) {
    throw new Error(
      `${text}\nA site run as a test run (${testRun}) sends nothing, so one of the run's servers broke its rule.`
    );
  }
  console.warn(
    `${text}\n(Not a test run by the site's rules, where a site may send; none left this machine.)`
  );
}
