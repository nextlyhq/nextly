/**
 * A published package's dependency on a sibling that another published package
 * takes as a peer is a range (`workspace:^`), never an exact pin (`workspace:*`).
 *
 * A peer is installed once, at the top of the tree. When a package already in a
 * project pins that same sibling exactly as a dependency, npm cannot move the
 * peer to the new release while the old package still holds it, and it does
 * not nest a second copy: the upgrade stops with ERESOLVE. `nextly upgrade` and
 * a plain `npm install` both hit it while `@nextlyhq/plugin-sdk` pinned
 * `@nextlyhq/ui`, which `@nextlyhq/admin` takes as a peer. A range lets the
 * old package accept the new sibling, so npm moves them together.
 *
 * The packages version in lockstep, so a range still resolves to the release
 * a project installs; it only stops one package from holding the others back.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

const manifests = readdirSync(new URL("../packages/", import.meta.url), {
  withFileTypes: true,
})
  .filter(entry => entry.isDirectory())
  .map(
    entry => new URL(`../packages/${entry.name}/package.json`, import.meta.url)
  )
  .filter(url => existsSync(url))
  .map(url => JSON.parse(readFileSync(url, "utf8")))
  .filter(manifest => manifest.private !== true);

const published = new Set(manifests.map(manifest => manifest.name));

/** The siblings some published package takes as a peer. */
const peered = new Set(
  manifests.flatMap(manifest =>
    Object.keys(manifest.peerDependencies ?? {}).filter(name =>
      published.has(name)
    )
  )
);

describe("a sibling another package takes as a peer", () => {
  it("is read from the published packages", () => {
    // Two empty sets agree: the population must be there before the check
    // below can mean anything.
    expect(manifests.length).toBeGreaterThan(15);
    expect(peered.has("@nextlyhq/ui")).toBe(true);
    expect(peered.has("@nextlyhq/plugin-sdk")).toBe(true);
  });

  it("is never pinned exactly as a dependency, so npm can move it in an upgrade", () => {
    const pinned = manifests.flatMap(manifest =>
      Object.entries(manifest.dependencies ?? {})
        .filter(([name, range]) => peered.has(name) && range === "workspace:*")
        .map(([name]) => `${manifest.name} -> ${name}`)
    );
    expect(pinned).toEqual([]);
  });
});
