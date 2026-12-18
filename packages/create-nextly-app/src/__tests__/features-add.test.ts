/**
 * The features ticked at install are added by the project's own
 * `nextly plugins add`, which applies a plan only once it is approved. The
 * installer runs it with no terminal to ask at, so it must pass the approval
 * (`--yes`) the person gave by ticking the feature, or every add is refused
 * and the new project is left half made.
 */
import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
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
      {
        newProject: true,
        run: async (file, args) => {
          calls.push({ file, args });
        },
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

  describe("the Blank start's welcome page, which serves / as the Page Builder's pages route does", () => {
    const welcome = () =>
      path.join(cwd, "src", "app", "(frontend)", "page.tsx");
    const there = async () =>
      access(welcome()).then(
        () => true,
        () => false
      );

    beforeEach(async () => {
      await mkdir(path.dirname(welcome()), { recursive: true });
      await writeFile(welcome(), "export default function Page() {}\n");
    });

    /** The adds, each succeeding unless it adds `failing`. */
    const run =
      (failing?: string) =>
      async (_file: string, args: readonly string[]): Promise<void> => {
        if (failing !== undefined && args.includes(failing)) {
          throw new Error("the add failed");
        }
      };

    it("is removed from a new project once the Page Builder is added, so the build has one route for /", async () => {
      // The control: it is there until the add.
      expect(await there()).toBe(true);
      await addFeatures(cwd, ["page-builder"], "npm", () => {}, {
        newProject: true,
        run: run(),
      });
      expect(await there()).toBe(false);
    });

    it("stays where another feature is added", async () => {
      await addFeatures(cwd, ["seo", "forms"], "npm", () => {}, {
        newProject: true,
        run: run(),
      });
      expect(await there()).toBe(true);
    });

    it("stays when the Page Builder's add fails, so the project keeps a page at /", async () => {
      await expect(
        addFeatures(cwd, ["page-builder"], "npm", () => {}, {
          newProject: true,
          run: run("@nextlyhq/plugin-page-builder"),
        })
      ).rejects.toThrow("Adding Page Builder failed");
      expect(await there()).toBe(true);
    });

    it("stays in an app that was there already, whose page it is", async () => {
      await addFeatures(cwd, ["page-builder"], "npm", () => {}, {
        newProject: false,
        run: run(),
      });
      expect(await there()).toBe(true);
    });
  });

  it("shows the command to re-run by hand without the approval, so the plan is read first", () => {
    expect(featureCommand("page-builder", "pnpm")).toBe(
      "pnpm exec nextly plugins add @nextlyhq/plugin-page-builder"
    );
  });
});
