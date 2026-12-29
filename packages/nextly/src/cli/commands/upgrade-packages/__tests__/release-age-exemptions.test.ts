/**
 * `nextly upgrade` with pnpm leaves Nextly's release-age exemptions naming the
 * release it moved to, not the one it moved from.
 *
 * pnpm 12, installing a release younger than its `minimumReleaseAge`, adds the
 * new version to the exemption already naming the package, beside the old one:
 * `nextly@0.0.2-alpha.95 || 0.0.2-alpha.97`. The old version is no longer
 * installed, so its exemption only widens what may install without the wait.
 *
 * The flow runs the command's own code against a stand-in `pnpm` first on the
 * PATH that answers the registry and installs as pnpm 12 does, exemption
 * included. What would separate a command that replaces Nextly's entries from
 * one that does not:
 * - the old version left beside the new one;
 * - an unrelated package's exemption changed, or a wildcard or bare name;
 * - a Nextly version another project of the workspace still installs dropped;
 * - the file's comments, order or quoting lost;
 * - the file changed by a run that failed and put the project back.
 *
 * POSIX only: on Windows the manager runs through a `.cmd` shim.
 */
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { withoutGoneNextlyExemptions } from "../release-age-exemptions";
import { upgradePackages } from "../upgrade-packages";

const OLD = "0.0.2-alpha.95";
const NEW = "0.0.2-alpha.97";

/**
 * The stand-in `pnpm`. `view` answers the registry: the releases of a name, or
 * one release's manifest. `install` installs `nextly` and
 * `@nextlyhq/blocks-engine` at the version `package.json` names, writes the
 * lockfile, and adds that version to each exemption naming the package, as
 * pnpm 12 does for a release younger than its wait. With `$FAIL` it then
 * fails the install of the new release, having written all of that, as an
 * install whose package script fails does.
 */
const STAND_IN = `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
if (args[0] === "view") {
  const spec = args[1];
  const at = spec.lastIndexOf("@");
  if (at > 0) {
    console.log(JSON.stringify({ name: spec.slice(0, at), version: spec.slice(at + 1), peerDependencies: {} }));
  } else {
    console.log(JSON.stringify({ "dist-tags": { alpha: "${NEW}", latest: "${NEW}" }, versions: ["${OLD}", "${NEW}"] }));
  }
  process.exit(0);
}
const version = JSON.parse(fs.readFileSync("package.json", "utf8")).dependencies.nextly;
for (const name of ["nextly", "@nextlyhq/blocks-engine"]) {
  fs.mkdirSync("node_modules/" + name, { recursive: true });
  fs.writeFileSync("node_modules/" + name + "/package.json", JSON.stringify({ name, version }));
}
const others = process.env.KEEP_IN_LOCK ? process.env.KEEP_IN_LOCK.split(",") : [];
fs.writeFileSync(
  "pnpm-lock.yaml",
  "lockfileVersion: '9.0'\\npackages:\\n" +
    ["nextly@" + version, "'@nextlyhq/blocks-engine@" + version + "'", ...others]
      .map(key => "  " + key + ":\\n    resolution: {integrity: sha512-x}\\n")
      .join("")
);
const workspaceFile = process.env.WORKSPACE_FILE || "pnpm-workspace.yaml";
if (process.env.CREATE_WORKSPACE === "1" && version === "${NEW}" && !fs.existsSync(workspaceFile)) {
  fs.writeFileSync(workspaceFile, "minimumReleaseAgeExclude:\\n  - nextly@" + version + "\\n");
}
const workspace = fs.readFileSync(workspaceFile, "utf8");
fs.writeFileSync(
  workspaceFile,
  workspace.replace(/(nextly(?:hq\\/blocks-engine)?@[0-9][^'"#\\n]*?)(['"]?)( +#.*)?$/gm, (line, entry, quote, comment) =>
    entry.includes(version) ? line : entry + " || " + version + quote + (comment ?? "")
  )
);
// A failure after the files were written, as where a package's script fails.
if (process.env.FAIL === "1" && version === "${NEW}") process.exit(1);
`;

/** The project's exemptions as its author wrote them, comments and an unrelated list included. */
const WORKSPACE = `packages: []
# Nextly releases install the day they are published.
minimumReleaseAgeExclude:
  - 'nextly@${OLD}' # the CMS
  - "@nextlyhq/blocks-engine@${OLD}"
  - left-pad@1.3.0 || 1.3.1
  - '@nextlyhq/plugin-*'
  - create-nextly-app
allowBuilds:
  sharp: true
`;

let folder: string;
const lines: string[] = [];

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "nextly-release-age-"));
  const bin = join(folder, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "pnpm"), STAND_IN);
  chmodSync(join(bin, "pnpm"), 0o755);
  vi.stubEnv("PATH", `${bin}:${process.env.PATH ?? ""}`);
  const project = join(folder, "app");
  mkdirSync(project);
  writeFileSync(
    join(project, "package.json"),
    `${JSON.stringify(
      {
        name: "app",
        dependencies: { nextly: OLD, "@nextlyhq/blocks-engine": OLD },
      },
      null,
      2
    )}\n`
  );
  writeFileSync(
    join(project, "pnpm-lock.yaml"),
    `lockfileVersion: '9.0'\npackages:\n  nextly@${OLD}:\n    resolution: {integrity: sha512-x}\n`
  );
  for (const name of ["nextly", "@nextlyhq/blocks-engine"]) {
    mkdirSync(join(project, "node_modules", name), { recursive: true });
    writeFileSync(
      join(project, "node_modules", name, "package.json"),
      JSON.stringify({ name, version: OLD })
    );
  }
  writeFileSync(join(project, "pnpm-workspace.yaml"), WORKSPACE);
  lines.length = 0;
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(folder, { recursive: true, force: true });
});

const upgrade = () =>
  upgradePackages({
    projectDir: join(folder, "app"),
    version: NEW,
    dryRun: false,
    log: line => lines.push(line),
    report: () => {},
  });

const workspaceFile = () =>
  readFileSync(join(folder, "app", "pnpm-workspace.yaml"), "utf8");

describe.skipIf(process.platform === "win32")(
  "nextly upgrade with pnpm",
  () => {
    it("leaves each Nextly exemption naming only the release it moved to", async () => {
      const upgraded = await upgrade();

      // POPULATION CONTROL: the stand-in moved the packages and added the new
      // version beside the old one, as pnpm 12 does, before the command read it.
      expect(upgraded).toMatchObject({ moved: true, version: NEW });
      expect(workspaceFile()).toBe(`packages: []
# Nextly releases install the day they are published.
minimumReleaseAgeExclude:
  - 'nextly@${NEW}' # the CMS
  - "@nextlyhq/blocks-engine@${NEW}"
  - left-pad@1.3.0 || 1.3.1
  - '@nextlyhq/plugin-*'
  - create-nextly-app
allowBuilds:
  sharp: true
`);
      expect(lines).toContain(
        `pnpm-workspace.yaml: the release-age exemption nextly@${OLD} || ${NEW} now names ${NEW} only.`
      );
    });

    it("keeps an old version the lockfile still installs, for another project of the workspace", async () => {
      vi.stubEnv("KEEP_IN_LOCK", `'@nextlyhq/blocks-engine@${OLD}'`);

      await upgrade();

      expect(workspaceFile()).toContain(
        `  - "@nextlyhq/blocks-engine@${OLD} || ${NEW}"\n`
      );
      expect(workspaceFile()).toContain(`  - 'nextly@${NEW}' # the CMS\n`);
    });

    it("removes a workspace file the failed install created", async () => {
      rmSync(join(folder, "app", "pnpm-workspace.yaml"));
      vi.stubEnv("FAIL", "1");
      vi.stubEnv("CREATE_WORKSPACE", "1");

      await expect(upgrade()).rejects.toThrow();

      expect(existsSync(join(folder, "app", "pnpm-workspace.yaml"))).toBe(
        false
      );
    });

    it("leaves a workspace root's file alone where the project keeps a lockfile of its own", async () => {
      // The workspace's settings sit a folder above, and this project has its
      // own lockfile: another project's lockfile may still install the old
      // release, so its exemption stays as pnpm left it.
      rmSync(join(folder, "app", "pnpm-workspace.yaml"));
      writeFileSync(join(folder, "pnpm-workspace.yaml"), WORKSPACE);
      vi.stubEnv("WORKSPACE_FILE", join(folder, "pnpm-workspace.yaml"));

      const upgraded = await upgrade();

      expect(upgraded).toMatchObject({ moved: true, version: NEW });
      expect(
        readFileSync(join(folder, "pnpm-workspace.yaml"), "utf8")
      ).toContain(`  - 'nextly@${OLD} || ${NEW}' # the CMS\n`);
    });

    it("leaves the file alone in a workspace root whose projects keep lockfiles of their own", async () => {
      // The root's lockfile does not describe its projects' installs, one of
      // which may still be on the old release.
      writeFileSync(
        join(folder, "app", "pnpm-workspace.yaml"),
        `sharedWorkspaceLockfile: false\n${WORKSPACE}`
      );

      const upgraded = await upgrade();

      expect(upgraded).toMatchObject({ moved: true, version: NEW });
      expect(workspaceFile()).toContain(
        `  - 'nextly@${OLD} || ${NEW}' # the CMS\n`
      );
    });

    it("puts a workspace root's file back when the install fails", async () => {
      rmSync(join(folder, "app", "pnpm-workspace.yaml"));
      writeFileSync(join(folder, "pnpm-workspace.yaml"), WORKSPACE);
      vi.stubEnv("WORKSPACE_FILE", join(folder, "pnpm-workspace.yaml"));
      vi.stubEnv("FAIL", "1");

      await expect(upgrade()).rejects.toThrow();

      expect(readFileSync(join(folder, "pnpm-workspace.yaml"), "utf8")).toBe(
        WORKSPACE
      );
    });

    it("puts the file back with the project when the install fails", async () => {
      vi.stubEnv("FAIL", "1");

      await expect(upgrade()).rejects.toThrow();

      // POPULATION CONTROL: the project was put back at the old release.
      expect(
        JSON.parse(
          readFileSync(
            join(folder, "app", "node_modules", "nextly", "package.json"),
            "utf8"
          )
        )
      ).toMatchObject({ version: OLD });
      expect(workspaceFile()).toBe(WORKSPACE);
    });
  }
);

describe("withoutGoneNextlyExemptions", () => {
  const lock = `packages:\n  nextly@${NEW}:\n  '@nextlyhq/ui@${NEW}':\n`;

  it("removes an exemption whose every version is gone from the lockfile", () => {
    const { text, changes } = withoutGoneNextlyExemptions(
      `minimumReleaseAgeExclude:\n- nextly@${OLD}\n- '@nextlyhq/ui@${NEW}'\nother: 1\n`,
      lock
    );

    expect(text).toBe(
      `minimumReleaseAgeExclude:\n- '@nextlyhq/ui@${NEW}'\nother: 1\n`
    );
    expect(changes).toEqual([{ from: `nextly@${OLD}`, to: undefined }]);
  });

  it("keeps the exemption of a Nextly package the lockfile does not install", () => {
    // Written ahead of adding a plugin: not the upgrade's to remove.
    const yaml = `minimumReleaseAgeExclude:\n  - '@nextlyhq/plugin-seo@${NEW}'\n`;

    expect(withoutGoneNextlyExemptions(yaml, lock)).toEqual({
      text: yaml,
      changes: [],
    });
  });

  it("keeps a file's Windows line endings", () => {
    const { text } = withoutGoneNextlyExemptions(
      `minimumReleaseAgeExclude:\r\n  - nextly@${OLD} || ${NEW}\r\nother: 1\r\n`,
      lock
    );

    expect(text).toBe(
      `minimumReleaseAgeExclude:\r\n  - nextly@${NEW}\r\nother: 1\r\n`
    );
  });

  it("leaves another key's list, a negation and a range alone", () => {
    const yaml = `onlyBuiltDependencies:\n  - nextly@${OLD}\nminimumReleaseAgeExclude:\n  - '!nextly@${OLD}'\n  - nextly@^0.0.2\n`;

    expect(withoutGoneNextlyExemptions(yaml, lock)).toEqual({
      text: yaml,
      changes: [],
    });
  });

  it("does not take a package whose name ends in a Nextly name for it", () => {
    const yaml = `minimumReleaseAgeExclude:\n  - nextly@${OLD}\n`;

    // The lockfile installs `not-nextly` at the old version, and `nextly` only
    // at the new one.
    const { text } = withoutGoneNextlyExemptions(
      yaml,
      `packages:\n  not-nextly@${OLD}:\n  nextly@${NEW}:\n`
    );

    expect(text).toBe(`minimumReleaseAgeExclude:\n`);
  });
});
