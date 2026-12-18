/**
 * Upload Validation — the SVG sanitiser on a Node without `require(esm)`
 *
 * jsdom, the DOM DOMPurify runs on in Node, is CommonJS and `require()`s
 * packages published only as ES modules. Node allows that from 20.19 /
 * 22.12 on, but a host can turn it off: AWS Lambda, and so Vercel
 * functions, start Node with `--no-experimental-require-module`. There,
 * loading jsdom throws ERR_REQUIRE_ESM, and no `import()` on our side can
 * help, because the failing `require()` calls are inside jsdom.
 *
 * So on such a host the same DOMPurify + jsdom runs in a worker thread
 * started with `--experimental-require-module`, which turns the feature
 * back on for that thread only. The worker runs the very same purify
 * function the main path runs (passed as its source text), on the same
 * DOMPurify module, so the two paths cannot drift apart.
 *
 * Bounds: one worker per pool, made at first use and reused (uploads that
 * arrive together queue for it instead of each loading jsdom), unref'd so an
 * idle worker never keeps the process alive. Each call has a time limit
 * while the worker runs it; on a timeout, a crash or a worker that cannot
 * load, that call is refused, the worker is terminated, and the calls
 * behind it go to a fresh worker. A refused call is an error, never
 * unsanitised bytes: the caller fails the upload.
 *
 * @module services/upload-validation/svg-sanitiser-worker
 */
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";

import type isomorphicDomPurify from "isomorphic-dompurify";

import { NextlyError } from "../../errors/nextly-error";

/** The DOMPurify instance `isomorphic-dompurify` exports. */
export type SvgPurifier = typeof isomorphicDomPurify;

/**
 * Sanitises markup with a DOMPurify instance. Must reference nothing
 * outside its own body: the worker rebuilds it from its source text.
 */
export type PurifyFn = (dompurify: SvgPurifier, dirty: string) => string;

/** How long one sanitise may take in the worker, loading jsdom included. */
const SVG_WORKER_TIMEOUT_MS = 15_000;

/** The flag that turns `require(esm)` back on inside the worker. */
const REQUIRE_MODULE_FLAG = "--experimental-require-module";

/**
 * The worker's code. CommonJS, so its `require()` takes the module path
 * the pool resolved; `require(esm)` is on in this thread, so jsdom loads.
 */
const WORKER_SOURCE = `
const { parentPort, workerData } = require("node:worker_threads");
const dompurify = require(workerData.modulePath);
const purify = new Function("return (" + workerData.purifySource + ")")();
parentPort.on("message", ({ id, dirty }) => {
  try {
    parentPort.postMessage({ id, clean: purify(dompurify, dirty) });
  } catch (error) {
    parentPort.postMessage({
      id,
      error: error instanceof Error ? error.message : String(error),
    });
  }
});
`;

interface WorkerReply {
  id: number;
  clean?: string;
  error?: string;
}

/** A call waiting its turn. */
interface Job {
  dirty: string;
  resolve: (clean: string) => void;
  reject: (error: Error) => void;
}

/** The one call the worker is running now. */
interface Running {
  id: number;
  job: Job;
  timer: ReturnType<typeof setTimeout>;
}

export interface SvgWorkerPoolOptions {
  /** The sanitise the worker runs; the main path's own function. */
  purify: PurifyFn;
  /** Absolute path of the DOMPurify module the worker loads. */
  modulePath: string;
  /** Per-call limit; defaults to {@link SVG_WORKER_TIMEOUT_MS}. */
  timeoutMs?: number;
}

export interface SvgWorkerPool {
  /** Sanitises `dirty` in the worker. Rejects rather than return unsanitised markup. */
  purify(dirty: string): Promise<string>;
  /** Terminates the worker, refusing any call still waiting. */
  close(): Promise<void>;
  /** Whether a worker is running now (for tests: nothing leaks). */
  readonly running: boolean;
}

/** The operator-facing explanation when the worker itself cannot sanitise. */
function workerFailure(detail: string, cause?: Error): NextlyError {
  return new NextlyError({
    code: "INTERNAL_ERROR",
    publicMessage: "An unexpected error occurred.",
    logMessage:
      "The SVG sanitiser could not run. This Node.js runtime has require(esm) " +
      "turned off (process.features.require_module is false, as on AWS Lambda " +
      "and hosts built on it), so it ran in a worker with " +
      `${REQUIRE_MODULE_FLAG}, and that failed too: ${detail}. ` +
      `Set NODE_OPTIONS=${REQUIRE_MODULE_FLAG} on this host. ` +
      "The upload was refused; nothing unsanitised was stored.",
    cause,
  });
}

/**
 * A pool holding at most one sanitiser worker. Calls queue here, in this
 * thread, and the worker is handed one at a time, so a call's time limit
 * runs only while the worker is on it: calls waiting behind others are
 * never timed out by the wait. A call that fails (timeout, crash, a
 * worker that cannot load) is refused on its own; the worker is stopped
 * and the calls behind it go to a fresh one. Sanitising has no side
 * effects, so nothing is lost by that.
 */
export function createSvgWorkerPool(
  options: SvgWorkerPoolOptions
): SvgWorkerPool {
  const timeoutMs = options.timeoutMs ?? SVG_WORKER_TIMEOUT_MS;
  const purifySource = String(options.purify);
  const queue: Job[] = [];
  let worker: Worker | null = null;
  let running: Running | null = null;
  let nextId = 0;

  // Stops the worker and refuses the call it was running. The worker is
  // dropped before it is terminated, so its own exit event finds it is no
  // longer current and does nothing.
  const fail = (error: Error): void => {
    const current = worker;
    worker = null;
    if (current) void current.terminate();
    const failed = running;
    running = null;
    if (failed) {
      clearTimeout(failed.timer);
      failed.job.reject(error);
    }
  };

  const start = (): Worker => {
    const created = new Worker(WORKER_SOURCE, {
      eval: true,
      execArgv: [REQUIRE_MODULE_FLAG],
      workerData: { modulePath: options.modulePath, purifySource },
    });
    created.on("message", (reply: WorkerReply) => {
      if (worker !== created || running?.id !== reply.id) return;
      const done = running;
      running = null;
      clearTimeout(done.timer);
      if (typeof reply.clean === "string") done.job.resolve(reply.clean);
      else done.job.reject(workerFailure(reply.error ?? "no result"));
      next();
    });
    created.on("error", error => {
      if (worker !== created) return;
      fail(workerFailure(error.message, error));
      next();
    });
    created.on("exit", code => {
      if (worker !== created) return;
      fail(workerFailure(`it exited (code ${code})`));
      next();
    });
    // After the listeners: adding one refs the worker again.
    created.unref();
    return created;
  };

  // Hands the worker the next call, starting a worker if none is running.
  const next = (): void => {
    while (!running && queue.length > 0) {
      const job = queue.shift() as Job;
      let target: Worker;
      try {
        worker ??= start();
        target = worker;
      } catch (error) {
        const cause = error instanceof Error ? error : new Error(String(error));
        job.reject(
          workerFailure(`it could not start (${cause.message})`, cause)
        );
        continue;
      }
      const id = nextId++;
      const timer = setTimeout(() => {
        if (running?.id !== id) return;
        fail(workerFailure(`it took longer than ${timeoutMs} ms`));
        next();
      }, timeoutMs);
      running = { id, job, timer };
      target.postMessage({ id, dirty: job.dirty });
    }
  };

  return {
    purify(dirty) {
      return new Promise<string>((resolve, reject) => {
        queue.push({ dirty, resolve, reject });
        next();
      });
    },
    async close() {
      const current = worker;
      const closed = workerFailure("the pool was closed");
      fail(closed);
      for (const job of queue.splice(0)) job.reject(closed);
      if (current) await current.terminate();
    },
    get running() {
      return worker !== null;
    },
  };
}

/** The package the worker loads: DOMPurify set up on jsdom. */
const SANITISER_PACKAGE = "isomorphic-dompurify";

/**
 * Where the sanitiser package is on disk, for the worker to `require()`.
 *
 * Asked of Node through `process.getBuiltinModule`, which a bundler does not
 * see: Turbopack rewrites a visible `createRequire(...).resolve("x")` into a
 * module id of its bundle, a number no worker can load (seen in a
 * `next build` of an app, which bundles part of nextly even with nextly
 * listed as external). Tried from this file first (an installed nextly),
 * then from the app's folder (a hoisted install), then among the packages
 * Next.js links into `.next/node_modules` for a server external.
 */
function sanitiserModulePath(): string {
  const { createRequire } = process.getBuiltinModule("node:module");
  const app = process.cwd();
  const tried: string[] = [];
  const bases = [
    import.meta.url,
    pathToFileURL(join(app, "package.json")).href,
  ];
  for (const base of bases) {
    try {
      return createRequire(base).resolve(SANITISER_PACKAGE);
    } catch (error) {
      tried.push(
        `${base}: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  }
  const linked = join(app, ".next", "node_modules");
  try {
    const name = readdirSync(linked).find(
      entry =>
        entry === SANITISER_PACKAGE || entry.startsWith(`${SANITISER_PACKAGE}-`)
    );
    if (name)
      return createRequire(join(linked, name, "index.js")).resolve(
        join(linked, name)
      );
    tried.push(`${linked}: no ${SANITISER_PACKAGE} link`);
  } catch (error) {
    tried.push(
      `${linked}: ${error instanceof Error ? error.message : String(error)}`
    );
  }
  throw workerFailure(
    `${SANITISER_PACKAGE} could not be found (${tried.join("; ")})`
  );
}

let defaultPool: SvgWorkerPool | null = null;

/** The process's pool, sanitising with `purify` on the sanitiser package. */
export function sharedSvgWorkerPool(purify: PurifyFn): SvgWorkerPool {
  defaultPool ??= createSvgWorkerPool({
    purify,
    modulePath: sanitiserModulePath(),
  });
  return defaultPool;
}
