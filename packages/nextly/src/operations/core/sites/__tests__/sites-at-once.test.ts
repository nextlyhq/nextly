/**
 * `nextly sites add` and `remove` run at once, in one project, keep each other's changes: each
 * reads the saved list afresh, checks the name again and writes, under the project's lock, while
 * the site's discovery document is read outside it.
 *
 * The runs are the operations' own, called side by side in this process, with the first held at
 * the site's answer (`hold`) until the other has finished, so the interleaving is certain. One
 * more test runs two real `nextly sites add` processes at once, as two terminals would.
 *
 * What separates a correct `add` from a plausible broken one: one that writes the list it read
 * before asking the site puts back a site removed meanwhile and drops one saved meanwhile, and one
 * that checks the name only before asking the site saves a name taken meanwhile over the other.
 */
import {
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  startFixtureSite,
  type FixtureSite,
} from "../../../../cli/__tests__/helpers/fixture-site";
import {
  NEXTLY_RUN_TIMEOUT,
  runNextly,
} from "../../../../cli/__tests__/helpers/run-nextly";
import type { OperationRunContext } from "../../../definition";
import { SITES_OPERATIONS } from "..";

let project: string;
let home: string;
let startedIn: string;
const sites: FixtureSite[] = [];

/** The context a project operation runs with on this machine. */
const CONTEXT: OperationRunContext = {
  door: "local",
  access: { kind: "project", reason: "the test's own project" },
  site: null,
  plan: null,
};

/** The operation `id`'s own run, as the run path calls it. */
function runOf(id: string) {
  const op = SITES_OPERATIONS.find(each => each.id === id);
  if (op === undefined) throw new Error(`no ${id}`);
  return (input: Record<string, string>) => op.run(CONTEXT, input);
}

const add = runOf("sites.add");
const remove = runOf("sites.remove");

/** A promise and the function that settles it. */
function gate(): { opened: Promise<void>; open: () => void } {
  let open = () => {};
  const opened = new Promise<void>(resolve => {
    open = resolve;
  });
  return { opened, open };
}

/** The project's saved sites, by name and address. */
function saved(): Record<string, string> {
  const file = JSON.parse(
    readFileSync(join(project, "nextly.sites.json"), "utf8")
  ) as { sites: Record<string, { url: string }> };
  return Object.fromEntries(
    Object.entries(file.sites).map(([name, each]) => [name, each.url])
  );
}

/** A fixture site, closed after the test. */
async function aSite(): Promise<FixtureSite> {
  const site = await startFixtureSite();
  sites.push(site);
  return site;
}

beforeEach(() => {
  project = realpathSync(mkdtempSync(join(tmpdir(), "nextly-sites-at-once-")));
  home = realpathSync(mkdtempSync(join(tmpdir(), "nextly-sites-home-")));
  // The lock is kept in the person's settings folder: the test's own.
  vi.stubEnv("HOME", home);
  vi.stubEnv("XDG_CONFIG_HOME", join(home, ".config"));
  vi.stubEnv("APPDATA", join(home, "AppData", "Roaming"));
  startedIn = process.cwd();
  process.chdir(project);
});
afterEach(async () => {
  process.chdir(startedIn);
  vi.unstubAllEnvs();
  for (const site of sites.splice(0)) await site.close();
  rmSync(project, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});

describe("sites add and remove at once", () => {
  it("keeps a site saved while another add was asking its site", async () => {
    const slow = await aSite();
    const quick = await aSite();
    const held = gate();
    slow.hold = held.opened;
    const first = add({ name: "live", url: slow.url });
    // Once the slow site has been asked, the other add runs to its end.
    await vi.waitFor(() => expect(slow.requests).toHaveLength(1));
    await add({ name: "staging", url: quick.url });
    held.open();
    await first;
    expect(saved()).toEqual({ live: slow.url, staging: quick.url });
  });

  it("never puts back a site removed while an add was asking its site", async () => {
    const kept = await aSite();
    const slow = await aSite();
    await add({ name: "live", url: kept.url });
    const held = gate();
    slow.hold = held.opened;
    const adding = add({ name: "staging", url: slow.url });
    await vi.waitFor(() => expect(slow.requests).toHaveLength(1));
    await remove({ name: "live" });
    held.open();
    await adding;
    expect(saved()).toEqual({ staging: slow.url });
  });

  it("refuses a name saved by another add while it was asking its site", async () => {
    const slow = await aSite();
    const quick = await aSite();
    const held = gate();
    slow.hold = held.opened;
    const first = add({ name: "live", url: slow.url });
    await vi.waitFor(() => expect(slow.requests).toHaveLength(1));
    await add({ name: "live", url: quick.url });
    held.open();
    await expect(first).rejects.toMatchObject({ code: "SITE_NAME_TAKEN" });
    expect(saved()).toEqual({ live: quick.url });
  });

  it(
    "saves both of two nextly sites add processes run at once",
    async () => {
      const one = await aSite();
      const two = await aSite();
      writeFileSync(join(project, "package.json"), "{}\n");
      const env = {
        HOME: home,
        XDG_CONFIG_HOME: join(home, ".config"),
        APPDATA: join(home, "AppData", "Roaming"),
        NEXTLY_OUTPUT: undefined,
      };
      const runs = await Promise.all([
        runNextly(["sites", "add", "one", one.url], project, env),
        runNextly(["sites", "add", "two", two.url], project, env),
      ]);
      expect(runs.map(run => run.status)).toEqual([0, 0]);
      expect(saved()).toEqual({ one: one.url, two: two.url });
    },
    NEXTLY_RUN_TIMEOUT * 2
  );
});
