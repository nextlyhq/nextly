/**
 * The sanitiser worker: what a host without `require(esm)` runs instead of
 * the in-thread sanitise. Run here with `require(esm)` on, so both paths
 * can be compared on the same input: the worker must give exactly the
 * bytes the main path gives, and must refuse (never pass input through)
 * when it is slow, broken or cannot load.
 */
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { NextlyError } from "../../errors/nextly-error";

import { purifySvg } from "./sanitize-svg";
import {
  createSvgWorkerPool,
  type PurifyFn,
  type SvgWorkerPool,
} from "./svg-sanitiser-worker";

const FIXTURES = join(__dirname, "__tests__/fixtures/svg");
const MODULE_PATH = createRequire(import.meta.url).resolve(
  "isomorphic-dompurify"
);

const pools: SvgWorkerPool[] = [];
function pool(
  purify: PurifyFn,
  extra: { modulePath?: string; timeoutMs?: number } = {}
) {
  const created = createSvgWorkerPool({
    purify,
    modulePath: extra.modulePath ?? MODULE_PATH,
    timeoutMs: extra.timeoutMs,
  });
  pools.push(created);
  return created;
}

afterEach(async () => {
  await Promise.all(pools.splice(0).map(p => p.close()));
});

async function mainPath(dirty: string): Promise<string> {
  const { default: DOMPurify } = await import("isomorphic-dompurify");
  return purifySvg(DOMPurify, dirty);
}

/** The operator's explanation a worker failure carries. */
async function refusal(promise: Promise<string>): Promise<string> {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught
  );
  expect(error).toBeInstanceOf(NextlyError);
  return (error as NextlyError).logMessage ?? "";
}

describe("SVG sanitiser worker", () => {
  it("strips exactly what the main path strips, for every SVG fixture", async () => {
    const files = readdirSync(FIXTURES).filter(name => name.endsWith(".svg"));
    expect(files.length).toBeGreaterThanOrEqual(11);

    const worker = pool(purifySvg);
    for (const name of files) {
      const dirty = readFileSync(join(FIXTURES, name), "utf8");
      const [inThread, inWorker] = await Promise.all([
        mainPath(dirty),
        worker.purify(dirty),
      ]);
      expect(inWorker, name).toBe(inThread);
      // The fixtures are hostile or carry markup the sanitiser rewrites, so
      // equality with the input would mean nothing ran.
      expect(inWorker, name).not.toBe(dirty);
    }
  }, 60_000);

  it("answers calls that arrive together from one worker", async () => {
    const worker = pool(purifySvg);
    const inputs = [1, 2, 3].map(
      n =>
        `<svg xmlns="http://www.w3.org/2000/svg"><script>${n}</script><rect width="${n}"/></svg>`
    );
    const results = await Promise.all(
      inputs.map(dirty => worker.purify(dirty))
    );

    expect(results).toEqual(
      inputs.map(
        (_, i) =>
          `<svg xmlns="http://www.w3.org/2000/svg"><rect width="${i + 1}"></rect></svg>`
      )
    );
    expect(worker.running).toBe(true);
  }, 30_000);

  it("refuses only the call that runs past its time, and the calls behind it get a fresh worker", async () => {
    // Self-contained, as the worker rebuilds it from its source text.
    const hangsOnRequest: PurifyFn = (dompurify, dirty) => {
      if (dirty === "hang") {
        for (;;) {
          // Spins until the pool terminates the worker.
        }
      }
      return dompurify.sanitize(dirty);
    };
    const worker = pool(hangsOnRequest, { timeoutMs: 2_000 });

    // Queued behind the hanging call: its wait must not count against it.
    const hanging = refusal(worker.purify("hang"));
    const behind = worker.purify("<b>behind</b>");

    expect(await hanging).toContain("took longer than 2000 ms");
    await expect(behind).resolves.toBe("<b>behind</b>");
    await expect(worker.purify("<b>ok</b>")).resolves.toBe("<b>ok</b>");
  }, 30_000);

  it("stops nothing once a call has answered in time", async () => {
    const worker = pool(purifySvg, { timeoutMs: 1_500 });

    await worker.purify("<svg></svg>");
    // Past the limit of the call that already answered.
    await new Promise(resolve => setTimeout(resolve, 2_000));

    expect(worker.running).toBe(true);
    await expect(worker.purify("<svg><script>1</script></svg>")).resolves.toBe(
      "<svg></svg>"
    );
  }, 30_000);

  it("refuses with the cause and the host remedy when the worker cannot load the sanitiser", async () => {
    const worker = pool(purifySvg, {
      modulePath: join(FIXTURES, "no-such-sanitiser.cjs"),
    });

    const message = await refusal(worker.purify("<svg></svg>"));
    expect(message).toContain("no-such-sanitiser.cjs");
    expect(message).toContain("NODE_OPTIONS=--experimental-require-module");
    expect(worker.running).toBe(false);
  }, 30_000);

  it("refuses when the sanitise itself throws, rather than return the input", async () => {
    const throws: PurifyFn = () => {
      throw new Error("sanitiser broke");
    };
    const worker = pool(throws);

    const message = await refusal(
      worker.purify("<svg><script>1</script></svg>")
    );
    expect(message).toContain("sanitiser broke");
  }, 30_000);

  it("refuses calls still waiting when the pool closes", async () => {
    const worker = pool(purifySvg);
    const outcome = refusal(worker.purify("<svg></svg>"));
    await worker.close();

    expect(await outcome).toContain("the pool was closed");
    expect(worker.running).toBe(false);
  }, 30_000);
});
