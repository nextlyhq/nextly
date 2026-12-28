/**
 * Which of next, react and react-dom `nextly upgrade` moves with a release, read from that
 * release's own peer ranges: only a package installed outside its range, to the newest version
 * inside it, keeping how `package.json` declared it. Where anything it needs can't be read, the
 * package is left as it is and the run says which range to install.
 *
 * The project and the registry are handed in, so each answer here is the planner's alone; a real
 * install of the moves is `commands/__tests__/upgrade-packages.integration.test.ts`'s subject.
 */
import { describe, expect, it, vi } from "vitest";

import {
  planFrameworkMoves,
  type FrameworkPlanInputs,
} from "../framework-moves";
import type { RegistryAnswer } from "../registry-releases";

const NEXT_VERSIONS = ["16.4.6", "16.5.0", "16.5.1", "16.5.3", "17.0.0"];
const REACT_VERSIONS = ["19.2.4", "19.3.0", "19.3.2", "20.0.0-canary.1"];

const found = (versions: readonly string[]): RegistryAnswer => ({
  kind: "found",
  releases: { tags: {}, versions },
});

/** A project with `installed` versions, declared as `declared` says, upgrading to 2.0.0. */
function inputs(
  over: Partial<FrameworkPlanInputs> & {
    installedVersions?: Record<string, string>;
  } = {}
): FrameworkPlanInputs {
  const installedVersions = over.installedVersions ?? {
    next: "16.4.6",
    react: "19.3.0",
    "react-dom": "19.3.0",
  };
  return {
    version: "2.0.0",
    projectDir: "/app",
    manifest: {
      dependencies: {
        next: "16.4.6",
        react: "^19.3.0",
        "react-dom": "19.3.0",
      },
    },
    installed: (_dir, name) => installedVersions[name],
    peers: async () => ({
      kind: "found",
      peers: {
        next: "^16.5.1",
        react: "^19.3.0",
        "react-dom": "^19.3.0",
        sharp: "^0.35.6",
      },
    }),
    releases: async name =>
      found(name === "next" ? NEXT_VERSIONS : REACT_VERSIONS),
    ...over,
  };
}

describe("the framework packages an upgrade moves", () => {
  it("moves only a package outside the release's range, to the newest version inside it", async () => {
    const releases = vi.fn(async (name: string) =>
      found(name === "next" ? NEXT_VERSIONS : REACT_VERSIONS)
    );
    const plan = await planFrameworkMoves(inputs({ releases }));
    expect(plan).toEqual({
      moves: [
        {
          name: "next",
          declarations: [{ section: "dependencies", spec: "16.5.3" }],
          from: "16.4.6",
          to: "16.5.3",
          supported: "^16.5.1",
        },
      ],
      notes: [],
    });
    // The registry is asked only about the package that moves.
    expect(releases.mock.calls).toEqual([["next"]]);
  });

  it("keeps a ^ or ~ the old declaration had, and never moves to a prerelease the range leaves out", async () => {
    const plan = await planFrameworkMoves(
      inputs({
        manifest: {
          devDependencies: { next: "~16.4.6" },
          dependencies: { react: "^19.2.4", "react-dom": "^19.2.4" },
        },
        installedVersions: {
          next: "16.4.6",
          react: "19.2.4",
          "react-dom": "19.2.4",
        },
      })
    );
    expect(
      plan.moves.map(({ name, declarations }) => ({ name, declarations }))
    ).toEqual([
      {
        name: "next",
        declarations: [{ section: "devDependencies", spec: "~16.5.3" }],
      },
      {
        name: "react",
        declarations: [{ section: "dependencies", spec: "^19.3.2" }],
      },
      {
        name: "react-dom",
        declarations: [{ section: "dependencies", spec: "^19.3.2" }],
      },
    ]);
  });

  it("rewrites every declaration of a package declared in more than one section", async () => {
    // npm installs what `optionalDependencies` says over `dependencies`: rewriting only one
    // would leave the installed next where it was, and the upgrade would be put back.
    const plan = await planFrameworkMoves(
      inputs({
        manifest: {
          dependencies: { next: "16.4.6", react: "^19.3.0" },
          optionalDependencies: { next: "^16.4.6" },
        },
      })
    );
    expect(
      plan.moves.map(({ name, declarations }) => ({ name, declarations }))
    ).toEqual([
      {
        name: "next",
        declarations: [
          { section: "dependencies", spec: "16.5.3" },
          { section: "optionalDependencies", spec: "^16.5.3" },
        ],
      },
    ]);
  });

  it("leaves a package one of whose declarations is not a version of the registry", async () => {
    const plan = await planFrameworkMoves(
      inputs({
        manifest: {
          dependencies: { next: "16.4.6" },
          devDependencies: { next: "workspace:*" },
        },
      })
    );
    expect(plan.moves).toEqual([]);
    expect(plan.notes[0]).toContain("`workspace:*`");
  });

  it("moves nothing where every package is inside its range, and asks no registry", async () => {
    const releases = vi.fn();
    const plan = await planFrameworkMoves(
      inputs({
        installedVersions: {
          next: "16.5.3",
          react: "19.3.0",
          "react-dom": "19.3.0",
        },
        releases,
      })
    );
    expect(plan).toEqual({ moves: [], notes: [] });
    expect(releases).not.toHaveBeenCalled();
  });

  it("moves nothing, and asks nothing more, where the release's ranges can't be read", async () => {
    const releases = vi.fn();
    const plan = await planFrameworkMoves(
      inputs({
        peers: async () => ({
          kind: "unreadable",
          why: "https://registry.npmjs.org could not be reached: ENOTFOUND",
        }),
        releases,
      })
    );
    expect(plan.moves).toEqual([]);
    expect(plan.notes).toEqual([
      "The registry could not be asked which Next.js and React nextly 2.0.0 supports (https://registry.npmjs.org could not be reached: ENOTFOUND), so next, react and react-dom were left as they are. If `nextly migrate` then says one is outside its range, install a version inside it.",
    ]);
    expect(releases).not.toHaveBeenCalled();
  });

  it("leaves a package whose versions can't be read, and names the range to install", async () => {
    const plan = await planFrameworkMoves(
      inputs({
        releases: async () => ({ kind: "unreadable", why: "answered 503" }),
      })
    );
    expect(plan.moves).toEqual([]);
    expect(plan.notes).toEqual([
      "next 16.4.6 is outside the range nextly 2.0.0 supports (^16.5.1), and the registry could not be asked which versions of next exist (answered 503), so it was left as it is: install a version of next inside ^16.5.1.",
    ]);
  });

  it("leaves a package package.json doesn't declare as a registry version", async () => {
    const linked = await planFrameworkMoves(
      inputs({
        manifest: { dependencies: { next: "file:../next" } },
      })
    );
    expect(linked.moves).toEqual([]);
    expect(linked.notes).toEqual([
      "next 16.4.6 is outside the range nextly 2.0.0 supports (^16.5.1), and `package.json` declares it as `file:../next`, which is not a version of the registry, so it was left as it is: install a version of next inside ^16.5.1.",
    ]);

    // Installed from a workspace root above the project: nothing here to change.
    const undeclared = await planFrameworkMoves(inputs({ manifest: {} }));
    expect(undeclared.moves).toEqual([]);
    expect(undeclared.notes[0]).toContain("does not declare it");
  });

  it("leaves a package the registry holds no version of inside the range", async () => {
    const plan = await planFrameworkMoves(
      inputs({ releases: async () => found(["16.4.6", "17.0.0"]) })
    );
    expect(plan.moves).toEqual([]);
    expect(plan.notes).toEqual([
      "next 16.4.6 is outside the range nextly 2.0.0 supports (^16.5.1), and the registry holds no version of next inside it, so it was left as it is.",
    ]);
  });

  it("judges nothing a release declares no range for", async () => {
    const plan = await planFrameworkMoves(
      inputs({ peers: async () => ({ kind: "found", peers: {} }) })
    );
    expect(plan).toEqual({ moves: [], notes: [] });
  });
});
