/**
 * One start of the project in the working directory, as `next dev` (or
 * `next start`) makes it through the app's `instrumentation.ts`: Nextly's
 * own `getNextly`, handed the project's `nextly.config.ts`, then its
 * background work waited for and the instance shut down.
 *
 * Every line the start writes to the console is kept with its level and
 * written, as JSON, to the file named by the first argument, so the test
 * that spawned it reads exactly what a person would see in the terminal. A
 * start that fails writes its error too, and exits 1.
 *
 * Run in its own process, not inside the test runner: the development start
 * reads the configuration file again through Node's VM, which Vitest does not
 * provide.
 *
 * @module first-start/start-once
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

/** A console line, by the level it was written at. */
interface Said {
  level: "warn" | "info" | "error" | "log";
  text: string;
}

const out = process.argv[2];
if (!out) throw new Error("start-once needs the file to write its lines to.");

const said: Said[] = [];
for (const level of ["warn", "info", "error", "log"] as const) {
  const write = console[level].bind(console);
  console[level] = (...parts: unknown[]) => {
    said.push({
      level,
      text: parts
        .map(part =>
          part instanceof Error
            ? (part.stack ?? part.message)
            : typeof part === "string"
              ? part
              : JSON.stringify(part)
        )
        .join(" "),
    });
    write(...parts);
  };
}

/**
 * The work a start leaves running once `getNextly` resolves (templates, the
 * code-field sync and the like), which can still write to the console. Nextly
 * keeps it on `globalThis` for its internal `startSettled`, which the package
 * does not export; awaited here so the lines it writes are counted.
 */
const startWork = globalThis as {
  __nextly_postInitTasks?: Promise<void> | null;
};

// An async function rather than top-level await: tsx compiles this file to
// CommonJS, which has none, as it does the playground's own scripts.
void (async () => {
  let failure: string | undefined;
  try {
    const { getNextly, shutdownNextly } = await import("nextly");
    const { default: config } = (await import(
      pathToFileURL(join(process.cwd(), "nextly.config.ts")).href
    )) as { default: Parameters<typeof getNextly>[0]["config"] };
    try {
      await getNextly({ config });
      await startWork.__nextly_postInitTasks;
    } finally {
      await shutdownNextly();
    }
  } catch (error) {
    // The code too: a refusal's public message is the same for many causes.
    const code = (error as { code?: unknown } | null)?.code;
    failure =
      error instanceof Error
        ? `${typeof code === "string" ? `${code}: ` : ""}${error.message}`
        : String(error);
  }
  writeFileSync(out, JSON.stringify({ said, failure }));
  process.exit(failure === undefined ? 0 : 1);
})();
