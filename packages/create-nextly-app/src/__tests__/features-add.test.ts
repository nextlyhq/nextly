/**
 * The features ticked at install are added by the project's own
 * `nextly plugins add`, which applies a plan only once it is approved. The
 * installer runs it with no terminal to ask at, so it must pass the approval
 * (`--yes`) the person gave by ticking the feature, or every add is refused
 * and the new project is left half made.
 */
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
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

    // Through npm's runner of the project's own nextly, which never fetches one.
    expect(calls.map(call => [call.file, ...call.args])).toEqual([
      [
        "npx",
        "--no",
        "nextly",
        "plugins",
        "add",
        "@nextlyhq/plugin-page-builder",
        "--yes",
      ],
      [
        "npx",
        "--no",
        "nextly",
        "plugins",
        "add",
        "@nextlyhq/plugin-seo",
        "--yes",
      ],
    ]);
    expect(added.map(entry => entry.feature)).toEqual(["page-builder", "seo"]);
  });

  describe("the Blank start's welcome page, which serves / as the Page Builder's pages route does", () => {
    const welcome = () =>
      path.join(cwd, "src", "app", "(frontend)", "page.tsx");
    const route = () =>
      path.join(cwd, "src", "app", "(frontend)", "[[...slug]]", "page.tsx");
    const WELCOME = "export default function Page() {}\n";
    const there = async (file: string) =>
      access(file).then(
        () => true,
        () => false
      );

    beforeEach(async () => {
      await mkdir(path.dirname(welcome()), { recursive: true });
      await writeFile(welcome(), WELCOME);
    });

    /**
     * The adds, as `nextly plugins add` makes them: the Page Builder's writes
     * its route unless `writes` is false, and the add of `failing` fails.
     * Records whether the welcome page was there when each add ran, which is
     * what decides whether the add names it as a conflict and copies nothing.
     */
    const adds = (options: { failing?: string; writes?: boolean } = {}) => {
      const welcomeAtTheAdd: boolean[] = [];
      const run = async (_file: string, args: readonly string[]) => {
        welcomeAtTheAdd.push(await there(welcome()));
        if (options.failing !== undefined && args.includes(options.failing)) {
          throw new Error("the add failed");
        }
        if (
          args.includes("@nextlyhq/plugin-page-builder") &&
          options.writes !== false
        ) {
          await mkdir(path.dirname(route()), { recursive: true });
          await writeFile(route(), "export default function Pages() {}\n");
        }
      };
      return { run, welcomeAtTheAdd };
    };

    it("is out of the way of a new project's Page Builder add, so the add writes the route, and gone after it", async () => {
      const { run, welcomeAtTheAdd } = adds();
      await addFeatures(cwd, ["page-builder"], "npm", () => {}, {
        newProject: true,
        run,
      });
      expect(welcomeAtTheAdd).toEqual([false]);
      expect(await there(welcome())).toBe(false);
      expect(await there(route())).toBe(true);
    });

    it("is put back, as it was, when the Page Builder's add fails", async () => {
      const { run } = adds({ failing: "@nextlyhq/plugin-page-builder" });
      await expect(
        addFeatures(cwd, ["page-builder"], "npm", () => {}, {
          newProject: true,
          run,
        })
      ).rejects.toThrow("Adding Page Builder failed");
      expect(await readFile(welcome(), "utf8")).toBe(WELCOME);
    });

    it("is put back when the add wrote no route in its place, so / still has a page", async () => {
      const { run } = adds({ writes: false });
      await addFeatures(cwd, ["page-builder"], "npm", () => {}, {
        newProject: true,
        run,
      });
      expect(await readFile(welcome(), "utf8")).toBe(WELCOME);
    });

    it("stays where another feature is added", async () => {
      const { run, welcomeAtTheAdd } = adds();
      await addFeatures(cwd, ["seo", "forms"], "npm", () => {}, {
        newProject: true,
        run,
      });
      expect(welcomeAtTheAdd).toEqual([true, true]);
      expect(await there(welcome())).toBe(true);
    });

    it("stays in an app that was there already, whose page it is", async () => {
      const { run, welcomeAtTheAdd } = adds();
      await addFeatures(cwd, ["page-builder"], "npm", () => {}, {
        newProject: false,
        run,
      });
      expect(welcomeAtTheAdd).toEqual([true]);
      expect(await there(welcome())).toBe(true);
    });
  });

  it("shows the command to re-run by hand without the approval, so the plan is read first", () => {
    expect(featureCommand("page-builder", "pnpm")).toBe(
      "pnpm exec nextly plugins add @nextlyhq/plugin-page-builder"
    );
  });
});
