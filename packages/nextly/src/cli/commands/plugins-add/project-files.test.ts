/**
 * A plugin's project files: copied new from its package and recorded, a
 * file already there left as it is with what to add by hand, an existing
 * `next.config` wrapped whatever language it is written in, the person's
 * conflicting files named and kept, and nothing written outside the project.
 */
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { parse } from "@babel/parser";
import { afterEach, describe, expect, it } from "vitest";

import {
  addProjectFiles,
  outsideProject,
  plannedFiles,
  pluginRecordFile,
  type AddProjectFilesInput,
} from "./project-files";

const made: string[] = [];

afterEach(() => {
  for (const dir of made.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

/** A folder holding `files`, each path from it. */
function folder(files: Record<string, string> = {}): string {
  const dir = mkdtempSync(join(tmpdir(), "nextly-project-files-"));
  made.push(dir);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return dir;
}

const read = (dir: string, path: string) =>
  readFileSync(join(dir, path), "utf8");

const ROUTE = "export const GET = () => new Response('sitemap');\n";
const PROXY = "export { proxy } from '@acme/seo/proxy';\n";

/** The package's templates. */
const packageDir = () =>
  folder({
    "templates/route.ts": ROUTE,
    "templates/proxy.ts": PROXY,
  });

const declaration: AddProjectFilesInput["declaration"] = {
  files: [
    { from: "templates/route.ts", to: "app/seo/[...slug]/route.ts" },
    { from: "templates/proxy.ts", to: "src/proxy.ts" },
  ],
};

const input = (
  cwd: string,
  pkg: string,
  more: Partial<AddProjectFilesInput> = {}
): AddProjectFilesInput => ({
  cwd,
  packageName: "@acme/seo",
  packageDir: pkg,
  declaration,
  parser: parse,
  recordFile: pluginRecordFile(cwd, join(cwd, "nextly.config.ts")),
  ...more,
});

const sha = (text: string) => createHash("sha256").update(text).digest("hex");

describe("adding a plugin's project files", () => {
  it("copies each file from the package and records it with its hash", async () => {
    const cwd = folder();
    const pkg = packageDir();
    expect(
      (await plannedFiles(cwd, "@acme/seo", declaration, parse)).map(each => [
        each.path,
        each.change,
      ])
    ).toEqual([
      ["app/seo/[...slug]/route.ts", "add"],
      ["src/proxy.ts", "add"],
    ]);

    const result = await addProjectFiles(input(cwd, pkg));
    expect(result).toEqual({
      added: ["app/seo/[...slug]/route.ts", "src/proxy.ts"],
      wrapped: [],
      left: [],
    });
    expect(read(cwd, "app/seo/[...slug]/route.ts")).toBe(ROUTE);
    expect(read(cwd, "src/proxy.ts")).toBe(PROXY);
    expect(JSON.parse(read(cwd, "nextly.plugins.json"))).toEqual({
      format: 1,
      plugins: {
        "@acme/seo": {
          files: [
            { path: "app/seo/[...slug]/route.ts", sha256: sha(ROUTE) },
            { path: "src/proxy.ts", sha256: sha(PROXY) },
          ],
        },
      },
    });
  });

  it("leaves a file that is there already as it is, says what to add by hand, and adds the rest", async () => {
    const cwd = folder({ "src/proxy.ts": "// mine\n" });
    const planned = await plannedFiles(cwd, "@acme/seo", declaration, parse);
    expect(planned[1]).toEqual({
      path: "src/proxy.ts",
      change: "kept",
      from: "templates/proxy.ts",
      wrapper: null,
      byHand: [
        "Add what @acme/seo/templates/proxy.ts holds to your src/proxy.ts.",
      ],
      reason:
        "src/proxy.ts is there already and is yours, so it is left as it is",
    });

    const result = await addProjectFiles(input(cwd, packageDir()));
    expect(result.added).toEqual(["app/seo/[...slug]/route.ts"]);
    expect(result.left.map(each => each.change)).toEqual(["kept"]);
    expect(read(cwd, "src/proxy.ts")).toBe("// mine\n");
    const recorded = JSON.parse(read(cwd, "nextly.plugins.json")) as {
      plugins: Record<string, { files: { path: string }[] } | undefined>;
    };
    // Only a file Nextly added is recorded, so removing it never takes yours.
    expect(recorded.plugins["@acme/seo"]?.files.map(f => f.path)).toEqual([
      "app/seo/[...slug]/route.ts",
    ]);
  });

  it("keeps what the record holds for other plugins and other keys", async () => {
    const cwd = folder({
      "nextly.plugins.json": JSON.stringify({
        format: 1,
        plugins: {
          "@acme/forms": { files: [{ path: "a.ts", sha256: "x" }], other: 1 },
        },
        later: true,
      }),
    });
    await addProjectFiles(input(cwd, packageDir()));
    const recorded = JSON.parse(read(cwd, "nextly.plugins.json")) as Record<
      string,
      unknown
    >;
    expect(recorded.later).toBe(true);
    expect(recorded.plugins).toMatchObject({
      "@acme/forms": { files: [{ path: "a.ts", sha256: "x" }], other: 1 },
      "@acme/seo": { files: expect.any(Array) },
    });
  });

  it("refuses a record it can't read, before it is overwritten", async () => {
    const cwd = folder({ "nextly.plugins.json": "{ not json" });
    await expect(addProjectFiles(input(cwd, packageDir()))).rejects.toThrow(
      /nextly\.plugins\.json can't be read/
    );
    expect(read(cwd, "nextly.plugins.json")).toBe("{ not json");
  });

  it("names a conflicting file of the person's own, and keeps it", async () => {
    const cwd = folder({ "app/sitemap.ts": "// my sitemap\n" });
    const withConflicts = {
      conflictingFiles: [
        {
          path: "app/sitemap.ts",
          reason: "the plugin's sitemap isn't served while it is there",
        },
        {
          path: "app/robots.ts",
          reason: "the plugin's robots.txt isn't served while it is there",
        },
      ],
    };
    const planned = await plannedFiles(cwd, "@acme/seo", withConflicts, parse);
    expect(planned).toEqual([
      {
        path: "app/sitemap.ts",
        change: "conflict",
        from: null,
        wrapper: null,
        byHand: [],
        reason: "the plugin's sitemap isn't served while it is there",
      },
    ]);
    const result = await addProjectFiles(
      input(cwd, packageDir(), { declaration: withConflicts })
    );
    expect(result.left).toEqual(planned);
    expect(read(cwd, "app/sitemap.ts")).toBe("// my sitemap\n");
  });

  it("copies no file while a conflicting file of the person's own is there, since the two would clash, and says what to do", async () => {
    // A page route of the person's own for "/" beside the plugin's catch-all
    // stops `next build`, so the copy waits until the person moves theirs.
    const cwd = folder({ "src/app/page.tsx": "// my home\n" });
    const clashing: AddProjectFilesInput["declaration"] = {
      files: [{ from: "templates/route.ts", to: "app/seo/[...slug]/route.ts" }],
      conflictingFiles: [
        { path: "src/app/page.tsx", reason: "it serves / too" },
      ],
    };
    const planned = await plannedFiles(cwd, "@acme/seo", clashing, parse);
    expect(planned.map(file => [file.path, file.change])).toEqual([
      ["app/seo/[...slug]/route.ts", "by-hand"],
      ["src/app/page.tsx", "conflict"],
    ]);
    expect(planned[0]?.reason).toContain("src/app/page.tsx");
    expect(planned[0]?.byHand).toEqual([
      "Copy @acme/seo/templates/route.ts to app/seo/[...slug]/route.ts once src/app/page.tsx is moved or removed.",
    ]);
    const result = await addProjectFiles(
      input(cwd, packageDir(), { declaration: clashing })
    );
    expect(result.added).toEqual([]);
    expect(result.left).toEqual(planned);
    expect(existsSync(join(cwd, "app/seo/[...slug]/route.ts"))).toBe(false);
    expect(read(cwd, "src/app/page.tsx")).toBe("// my home\n");
  });

  it("wraps the next.config the project has, in whichever language it is written", async () => {
    const cwd = folder({
      "next.config.mjs": "const nextConfig = {};\nexport default nextConfig;\n",
    });
    const wrapping = {
      files: [
        {
          edit: "wrap" as const,
          to: "next.config.ts",
          wrapper: { import: "@acme/seo/next", export: "withSeo" },
        },
      ],
    };
    const planned = await plannedFiles(cwd, "@acme/seo", wrapping, parse);
    expect(planned.map(each => [each.path, each.change])).toEqual([
      ["next.config.mjs", "wrap"],
    ]);
    const result = await addProjectFiles(
      input(cwd, packageDir(), { declaration: wrapping })
    );
    expect(result.wrapped).toEqual(["next.config.mjs"]);
    expect(read(cwd, "next.config.mjs")).toBe(
      'import { withSeo } from "@acme/seo/next";\nconst nextConfig = {};\nexport default withSeo(nextConfig);\n'
    );
    // A second run finds it wrapped and leaves it.
    expect(
      (await plannedFiles(cwd, "@acme/seo", wrapping, parse))[0]?.change
    ).toBe("wrapped");
  });

  it("refuses a template missing from the package", async () => {
    const cwd = folder();
    await expect(
      addProjectFiles(
        input(cwd, folder(), {
          declaration: { files: [{ from: "templates/x.ts", to: "x.ts" }] },
        })
      )
    ).rejects.toThrow(/The plugin's package has no templates\/x\.ts/);
    expect(existsSync(join(cwd, "x.ts"))).toBe(false);
  });
});

describe("nothing is written outside the project", () => {
  it.each([["../x"], ["/etc/x"], ["a/../../x"]])(
    "takes %s as outside it",
    async path => {
      expect(await outsideProject(folder(), path)).toBe(true);
    }
  );

  it("keeps the record in the project when the config is named outside it", () => {
    const cwd = folder();
    expect(pluginRecordFile(cwd, join(cwd, "config/nextly.config.ts"))).toBe(
      join(cwd, "config/nextly.plugins.json")
    );
    expect(pluginRecordFile(cwd, join(cwd, "../shared/nextly.config.ts"))).toBe(
      join(cwd, "nextly.plugins.json")
    );
  });

  it("takes a path inside it as inside", async () => {
    expect(await outsideProject(folder(), "app/new/route.ts")).toBe(false);
  });

  it.skipIf(process.platform === "win32")(
    "leaves a path through a link out of the project to the person",
    async () => {
      const outside = folder();
      const cwd = folder();
      symlinkSync(outside, join(cwd, "app"), "dir");
      expect(await outsideProject(cwd, "app/seo/route.ts")).toBe(true);

      const result = await addProjectFiles(
        input(cwd, packageDir(), {
          declaration: {
            files: [{ from: "templates/route.ts", to: "app/seo/route.ts" }],
          },
        })
      );
      expect(result.added).toEqual([]);
      expect(result.left[0]).toMatchObject({
        change: "by-hand",
        reason: expect.stringContaining("leads outside the project"),
      });
      expect(existsSync(join(outside, "seo"))).toBe(false);
    }
  );

  it.skipIf(process.platform === "win32")(
    "refuses a template that is a link out of the package",
    async () => {
      const secret = folder({ "secret.txt": "not the package's" });
      const pkg = folder();
      mkdirSync(join(pkg, "templates"));
      symlinkSync(join(secret, "secret.txt"), join(pkg, "templates/x.ts"));
      const cwd = folder();
      await expect(
        addProjectFiles(
          input(cwd, pkg, {
            declaration: { files: [{ from: "templates/x.ts", to: "x.ts" }] },
          })
        )
      ).rejects.toThrow(/leads outside the package/);
      expect(existsSync(join(cwd, "x.ts"))).toBe(false);
    }
  );

  it.skipIf(process.platform === "win32")(
    "never writes into .git through a link that leads there",
    async () => {
      const cwd = folder({ ".git/HEAD": "ref: refs/heads/main\n" });
      symlinkSync(join(cwd, ".git"), join(cwd, "assets"), "dir");
      const result = await addProjectFiles(
        input(cwd, packageDir(), {
          declaration: {
            files: [
              { from: "templates/route.ts", to: "assets/hooks/post-checkout" },
            ],
          },
        })
      );
      expect(result.added).toEqual([]);
      expect(result.left[0]).toMatchObject({
        change: "by-hand",
        reason: expect.stringContaining("inside .git or node_modules"),
      });
      expect(existsSync(join(cwd, ".git/hooks"))).toBe(false);
    }
  );

  it.skipIf(process.platform === "win32")(
    "refuses a record that is a link out of the project, before any file is written",
    async () => {
      const outside = folder();
      const cwd = folder();
      symlinkSync(
        join(outside, "record.json"),
        join(cwd, "nextly.plugins.json")
      );
      await expect(addProjectFiles(input(cwd, packageDir()))).rejects.toThrow(
        /nextly\.plugins\.json can't be written: .*leads outside the project/
      );
      expect(existsSync(join(outside, "record.json"))).toBe(false);
      expect(existsSync(join(cwd, "app"))).toBe(false);
    }
  );

  it("never writes into .git or node_modules", async () => {
    const cwd = folder();
    const result = await addProjectFiles(
      input(cwd, packageDir(), {
        declaration: {
          files: [{ from: "templates/route.ts", to: ".git/hooks/pre-commit" }],
        },
      })
    );
    expect(result.left[0]).toMatchObject({ change: "by-hand" });
    expect(existsSync(join(cwd, ".git"))).toBe(false);
  });
});
