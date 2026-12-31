/**
 * The SVG sanitiser on a Node that can't `require()` an ES module.
 *
 * Node turns `require(esm)` on by default from 20.19 / 22.12, but a host
 * may turn it off: AWS Lambda (and so Vercel functions) starts Node with
 * `--no-experimental-require-module`. jsdom is CommonJS and `require()`s
 * ES-module-only packages from inside itself, so on such a host loading it
 * throws ERR_REQUIRE_ESM and every SVG upload is refused.
 *
 * Judged in a process of its own started with that flag, on the source
 * module (Node strips its types), so nothing the test runner preloads can
 * hide the failure. The control: the child reports that `require(esm)` is
 * really off there.
 */
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { describe, expect, it } from "vitest";

import { sanitizeSvg } from "./sanitize-svg";

/** As an address: on Windows Node imports no bare path, whose drive it reads as a protocol. */
const SOURCE = pathToFileURL(
  resolve(import.meta.dirname, "sanitize-svg.ts")
).href;
const FIXTURES = join(import.meta.dirname, "__tests__/fixtures/svg");

const HOSTILE =
  '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)">' +
  "<script>alert(2)</script>" +
  '<rect width="10" height="10" onclick="alert(3)"/>' +
  '<use href="https://example.com/x.svg#a"/>' +
  "</svg>";

interface ChildResult {
  requireModule: boolean;
  outputs: Record<string, string>;
}

/**
 * Sanitises each input in a child Node with `require(esm)` turned off. The
 * source's relative imports carry no extension, so a resolve hook adds `.ts`.
 */
function sanitiseInChild(inputs: Record<string, string>): ChildResult {
  const script = `
    import { registerHooks } from "node:module";
    registerHooks({
      resolve(specifier, context, nextResolve) {
        if (/^\\.\\.?\\//.test(specifier) && !/\\.[cm]?[jt]s$/.test(specifier)) {
          try {
            return nextResolve(specifier + ".ts", context);
          } catch {
            return nextResolve(specifier + "/index.ts", context);
          }
        }
        return nextResolve(specifier, context);
      },
    });
    const { sanitizeSvg } = await import(${JSON.stringify(SOURCE)});
    const inputs = JSON.parse(process.env.SVG_INPUTS);
    const outputs = {};
    for (const [name, svg] of Object.entries(inputs)) {
      outputs[name] = (await sanitizeSvg(Buffer.from(svg, "utf8"))).toString("utf8");
    }
    process.stdout.write(JSON.stringify({
      requireModule: process.features.require_module,
      outputs,
    }));
  `;
  const run = spawnSync(
    process.execPath,
    [
      "--no-experimental-require-module",
      "--experimental-transform-types",
      "--no-warnings",
      "--input-type=module",
      "-e",
      script,
    ],
    {
      cwd: resolve(import.meta.dirname, "../../.."),
      env: {
        ...process.env,
        SVG_INPUTS: JSON.stringify(inputs),
        NODE_OPTIONS: "",
      },
      encoding: "utf8",
      timeout: 60_000,
    }
  );
  if (run.status !== 0) {
    throw new Error(`sanitiser child exited ${run.status}:\n${run.stderr}`);
  }
  return JSON.parse(run.stdout) as ChildResult;
}

describe("sanitizeSvg where require(esm) is turned off", () => {
  it("sanitises every SVG fixture to exactly what it gives where require(esm) is on", async () => {
    const inputs: Record<string, string> = { hostile: HOSTILE };
    for (const name of readdirSync(FIXTURES)) {
      if (name.endsWith(".svg")) {
        inputs[name] = readFileSync(join(FIXTURES, name), "utf8");
      }
    }

    const { requireModule, outputs } = sanitiseInChild(inputs);

    expect(requireModule).toBe(false);
    expect(Object.keys(outputs).sort()).toEqual(Object.keys(inputs).sort());
    for (const [name, svg] of Object.entries(inputs)) {
      const here = (await sanitizeSvg(Buffer.from(svg, "utf8"))).toString(
        "utf8"
      );
      expect(outputs[name], name).toBe(here);
    }
    expect(outputs.hostile).toMatch(/<rect\b/);
    expect(outputs.hostile).not.toMatch(/<script\b/i);
    expect(outputs.hostile).not.toMatch(/\bon[a-z]+\s*=/i);
    expect(outputs.hostile).not.toMatch(/href\s*=\s*["']https?:/i);
  }, 90_000);
});
