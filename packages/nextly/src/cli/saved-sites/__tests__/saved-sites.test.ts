/**
 * Changes to a project's saved sites are made one at a time on this machine: each reads the
 * list afresh under the project's lock, so a change made meanwhile is never written over.
 *
 * What separates a correct change from a plausible broken one: a change that reads the list,
 * then writes it back without the lock, loses whatever another command saved in between. The
 * interleaving is made certain here rather than left to timing: the first change is held open,
 * after it has read the list, until the second has started.
 *
 * A change keeps every key the command line does not know, so a field a newer command line wrote
 * survives a change made with this one: a writer that builds each entry from the fields it knows
 * would drop it.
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

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  changeSavedSites,
  readSavedSites,
  siteAddressOf,
  type SavedSite,
} from "..";

let project: string;
let settings: string;

beforeEach(() => {
  project = realpathSync(mkdtempSync(join(tmpdir(), "nextly-saved-sites-")));
  settings = realpathSync(mkdtempSync(join(tmpdir(), "nextly-settings-")));
});
afterEach(() => {
  rmSync(project, { recursive: true, force: true });
  rmSync(settings, { recursive: true, force: true });
});

const site = (name: string): SavedSite => ({
  name,
  url: `https://${name}.example.com`,
  issuer: `https://${name}.example.com`,
});

/** A promise and the function that settles it. */
function gate(): { opened: Promise<void>; open: () => void } {
  let open = () => {};
  const opened = new Promise<void>(resolve => {
    open = resolve;
  });
  return { opened, open };
}

/** `changeSavedSites` in the test's project, with the test's own settings folder. */
const change = (
  edit: (sites: SavedSite[]) => SavedSite[] | Promise<SavedSite[]>
) => changeSavedSites(project, edit, { settingsFolder: settings });

/** Lets every pending callback run, so a change not held by the lock gets as far as it can. */
const settle = () => new Promise(resolve => setTimeout(resolve, 100));

describe("changes to a project's saved sites", () => {
  it("keeps both of two adds made at once", async () => {
    const held = gate();
    const read = gate();
    const first = change(async sites => {
      read.open();
      await held.opened;
      return [...sites, site("live")];
    });
    await read.opened;
    const second = change(sites => [...sites, site("staging")]);
    await settle();
    held.open();
    await Promise.all([first, second]);
    expect((await readSavedSites(project)).map(each => each.name)).toEqual([
      "live",
      "staging",
    ]);
  });

  it("never undoes a remove made while an add was in hand", async () => {
    await change(() => [site("live")]);
    const held = gate();
    const read = gate();
    const adding = change(async sites => {
      read.open();
      await held.opened;
      return [...sites, site("staging")];
    });
    await read.opened;
    const removing = change(sites =>
      sites.filter(each => each.name !== "live")
    );
    await settle();
    held.open();
    await Promise.all([adding, removing]);
    expect((await readSavedSites(project)).map(each => each.name)).toEqual([
      "staging",
    ]);
  });

  it("changes nothing where the change refuses, and lets the next one in", async () => {
    await change(() => [site("live")]);
    const before = readFileSync(join(project, "nextly.sites.json"), "utf8");
    await expect(
      change(() => {
        throw new Error("taken");
      })
    ).rejects.toThrow("taken");
    expect(readFileSync(join(project, "nextly.sites.json"), "utf8")).toBe(
      before
    );
    await change(sites => [...sites, site("staging")]);
    expect(await readSavedSites(project)).toHaveLength(2);
  });
});

describe("what a change keeps", () => {
  it("keeps a key it does not know, in an entry and beside the sites, and an env it can't read", async () => {
    const path = join(project, "nextly.sites.json");
    writeFileSync(
      path,
      JSON.stringify({
        note: "kept",
        sites: {
          live: {
            url: "https://live.example.com",
            issuer: "https://live.example.com",
            env: "preview",
            region: "eu",
          },
        },
      })
    );
    expect(await readSavedSites(project)).toEqual([
      // An env that is not an environment is read as none.
      {
        name: "live",
        url: "https://live.example.com",
        issuer: "https://live.example.com",
      },
    ]);
    await change(sites => [...sites, { ...site("staging"), env: "staging" }]);
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({
      note: "kept",
      sites: {
        live: {
          url: "https://live.example.com",
          issuer: "https://live.example.com",
          env: "preview",
          region: "eu",
        },
        staging: {
          url: "https://staging.example.com",
          issuer: "https://staging.example.com",
          env: "staging",
        },
      },
    });
  });
});

describe("a site named by its saved name", () => {
  it("is its saved address; an address stays itself; an unknown name is refused", async () => {
    await change(() => [site("live")]);
    expect(await siteAddressOf("live", project)).toBe(
      "https://live.example.com"
    );
    expect(await siteAddressOf("https://example.com", project)).toBe(
      "https://example.com"
    );
    await expect(siteAddressOf("staging", project)).rejects.toMatchObject({
      code: "SITE_NOT_SAVED",
    });
  });
});
