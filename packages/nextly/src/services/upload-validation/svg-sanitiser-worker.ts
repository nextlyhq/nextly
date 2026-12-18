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
 * arrive together queue on it instead of each loading jsdom), unref'd so an
 * idle worker never keeps the process alive. Every call has a timeout; on a
 * timeout, a crash or a worker that cannot load, the worker is terminated,
 * every waiting call is refused, and the next call starts a fresh worker.
 * A refused call is an error, never unsanitised bytes: the caller fails the
 * upload.
 *
 * @module services/upload-validation/svg-sanitiser-worker
 */
import { createRequire } from "node:module";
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

interface Waiting {
  resolve: (clean: string) => void;
  reject: (error: Error) => void;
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

/** A pool holding at most one sanitiser worker. */
export function createSvgWorkerPool(
  options: SvgWorkerPoolOptions
): SvgWorkerPool {
  const timeoutMs = options.timeoutMs ?? SVG_WORKER_TIMEOUT_MS;
  const purifySource = String(options.purify);
  const waiting = new Map<number, Waiting>();
  let worker: Worker | null = null;
  let nextId = 0;

  // Refuses every waiting call and stops the worker, so a stuck or broken
  // worker is never reused and no timer or thread outlives the failure.
  const fail = (error: Error): void => {
    const current = worker;
    worker = null;
    for (const call of waiting.values()) {
      clearTimeout(call.timer);
      call.reject(error);
    }
    waiting.clear();
    if (current) void current.terminate();
  };

  const start = (): Worker => {
    const created = new Worker(WORKER_SOURCE, {
      eval: true,
      execArgv: [REQUIRE_MODULE_FLAG],
      workerData: { modulePath: options.modulePath, purifySource },
    });
    created.on("message", (reply: WorkerReply) => {
      const call = waiting.get(reply.id);
      if (!call) return;
      waiting.delete(reply.id);
      clearTimeout(call.timer);
      if (typeof reply.clean === "string") call.resolve(reply.clean);
      else call.reject(workerFailure(reply.error ?? "no result"));
    });
    created.on("error", error => {
      if (worker === created) fail(workerFailure(error.message, error));
    });
    created.on("exit", code => {
      if (worker === created) fail(workerFailure(`it exited (code ${code})`));
    });
    // After the listeners: adding one refs the worker again.
    created.unref();
    return created;
  };

  return {
    purify(dirty) {
      worker ??= start();
      const target = worker;
      const id = nextId++;
      return new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => {
          if (worker === target) {
            fail(workerFailure(`it took longer than ${timeoutMs} ms`));
          }
        }, timeoutMs);
        waiting.set(id, { resolve, reject, timer });
        target.postMessage({ id, dirty });
      });
    },
    async close() {
      const current = worker;
      fail(workerFailure("the pool was closed"));
      if (current) await current.terminate();
    },
    get running() {
      return worker !== null;
    },
  };
}

let defaultPool: SvgWorkerPool | null = null;

/**
 * The process's pool, sanitising with `purify` on the DOMPurify module this
 * package depends on. `createRequire` resolves it from this file, as Node
 * would, and stays opaque to bundlers.
 */
export function sharedSvgWorkerPool(purify: PurifyFn): SvgWorkerPool {
  if (defaultPool) return defaultPool;
  let modulePath: string;
  try {
    modulePath = createRequire(import.meta.url).resolve("isomorphic-dompurify");
  } catch (error) {
    const cause = error instanceof Error ? error : new Error(String(error));
    throw workerFailure(
      `isomorphic-dompurify could not be found (${cause.message})`,
      cause
    );
  }
  defaultPool = createSvgWorkerPool({ purify, modulePath });
  return defaultPool;
}
