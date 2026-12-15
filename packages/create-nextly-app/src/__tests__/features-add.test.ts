/**
 * The features ticked at install are added by the project's own
 * `nextly plugins add`, which applies a plan only once it is approved. The
 * installer runs it with no terminal to ask at, so it must pass the approval
 * (`--yes`) the person gave by ticking the feature, or every add is refused
 * and the new project is left half made.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  addFeatures,
  featureCommand,
  type FeatureAdded,
} from "../installers/features";

describe("adding the features ticked at install", () => {
  let cwd: string;

  beforeEach(async () => {
    cwd = await mkdtemp(path.join(tmpdir(), "features-add-"));
  });

  afterEach(async () => {
    await rm(cwd, { recursive: true, force: true });
  });

  it("runs each plugins add approved, in the order ticked", async () => {
    const calls: { file: string; args: readonly string[] }[] = [];
    const added: FeatureAdded[] = [];
    await addFeatures(
      cwd,
      ["page-builder", "seo"],
      "npm",
      entry => added.push(entry),
      async (file, args) => {
        calls.push({ file, args });
      }
    );

    expect(calls.map(call => [call.file, ...call.args])).toEqual([
      [
        "npx",
        "nextly",
        "plugins",
        "add",
        "@nextlyhq/plugin-page-builder",
        "--yes",
      ],
      ["npx", "nextly", "plugins", "add", "@nextlyhq/plugin-seo", "--yes"],
    ]);
    expect(added.map(entry => entry.feature)).toEqual(["page-builder", "seo"]);
  });

  it("shows the command to re-run by hand without the approval, so the plan is read first", () => {
    expect(featureCommand("page-builder", "pnpm")).toBe(
      "pnpm exec nextly plugins add @nextlyhq/plugin-page-builder"
    );
  });
});
