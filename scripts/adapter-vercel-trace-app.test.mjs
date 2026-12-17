/**
 * Which packages the adapters' Vercel trace build checks, and the files it
 * expects `pnpm pack` to have written. The build and the deployment check
 * themselves run in package-smoke's `adapter-vercel-trace` job, which fails on
 * an adapter whose `@vercel/functions` import the build does not trace.
 */
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  adaptersWithPeer,
  packagesToPack,
  routeOf,
  tarballName,
  workspaceManifests,
} from "./adapter-vercel-trace-app.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

const manifest = (name, extra = {}) => ({
  dir: name.replace(/^@[^/]+\//, ""),
  name,
  version: "1.2.3",
  ...extra,
});
const PEER = { peerDependencies: { "@vercel/functions": "^3.0.0" } };

describe("the packages the trace build checks", () => {
  it("takes the published packages that declare @vercel/functions as a peer", () => {
    const manifests = [
      manifest("@x/adapter-a", PEER),
      manifest("@x/adapter-b", { ...PEER, private: true }),
      manifest("@x/plain"),
      manifest("@x/dev-only", {
        devDependencies: { "@vercel/functions": "3.10.4" },
      }),
    ];
    expect(adaptersWithPeer(manifests).map(m => m.name)).toEqual([
      "@x/adapter-a",
    ]);
  });

  it("packs each adapter with the workspace packages it depends on, once each", () => {
    const shared = manifest("@x/shared");
    const manifests = [
      manifest("@x/adapter-a", {
        ...PEER,
        dependencies: { "@x/shared": "workspace:*", pg: "^8" },
      }),
      manifest("@x/adapter-b", {
        ...PEER,
        dependencies: { "@x/shared": "workspace:*" },
      }),
      shared,
    ];
    expect(packagesToPack(manifests).map(m => m.name)).toEqual([
      "@x/adapter-a",
      "@x/shared",
      "@x/adapter-b",
    ]);
  });

  it("refuses an empty set, which would build an app that checks nothing", () => {
    expect(() => packagesToPack([manifest("@x/plain")])).toThrow(
      /nothing to check/
    );
  });

  it("refuses a workspace dependency it cannot find", () => {
    const manifests = [
      manifest("@x/adapter-a", {
        ...PEER,
        dependencies: { "@x/gone": "workspace:*" },
      }),
    ];
    expect(() => packagesToPack(manifests)).toThrow(
      /@x\/gone, which is not in the workspace/
    );
  });

  it("finds the PostgreSQL and MySQL adapters, and the shared one, in this repository", () => {
    const names = packagesToPack(workspaceManifests(ROOT)).map(m => m.name);
    expect(names).toEqual(
      expect.arrayContaining([
        "@nextlyhq/adapter-postgres",
        "@nextlyhq/adapter-mysql",
        "@nextlyhq/adapter-drizzle",
      ])
    );
  });
});

describe("names the build relies on", () => {
  it("expects the tarball name `pnpm pack` writes, scoped or not", () => {
    expect(
      tarballName(
        manifest("@nextlyhq/adapter-postgres", { version: "0.0.2-alpha.87" })
      )
    ).toBe("nextlyhq-adapter-postgres-0.0.2-alpha.87.tgz");
    expect(tarballName(manifest("nextly"))).toBe("nextly-1.2.3.tgz");
  });

  it("names each adapter's route after its package", () => {
    expect(routeOf(manifest("@nextlyhq/adapter-mysql"))).toBe("adapter-mysql");
  });
});
