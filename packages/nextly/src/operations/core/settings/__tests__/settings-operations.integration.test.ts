/**
 * `settings get` and `settings set` through the local door, on every
 * configured dialect, reaching the site only through the handle the door
 * gives:
 * - the site's name changes as a `change`; `siteUrl` and `adminEmail`, which
 *   guard sign-in links and the site's notices, plan as `critical`, and a dry
 *   run of one changes nothing;
 * - a person without `update-settings` is refused before anything is read,
 *   and one without `read-settings` cannot read them; the settings namespace
 *   asks the same of every call, so the Direct API refuses such a person too;
 * - a value the settings screen refuses (a `javascript:` site address) is
 *   refused here, and nothing is stored.
 *
 * What separates a correct path from a plausible broken one: a level declared
 * once for every key (the sign-in setting would plan as a `change`), a dry
 * run made by writing (the value would move), a permission asked only by the
 * run path (the Direct API case would pass), and a second, looser schema (the
 * script address would be stored).
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, describe, expect, it } from "vitest";

import { Nextly } from "../../../../direct-api/nextly";
import { getConfiguredTestDialects } from "../../../../plugins/test-nextly";
import {
  codeOf,
  installSite,
  runLocal,
  type Site,
} from "../../__tests__/site-operations-harness";

let site: Site | undefined;

afterEach(async () => {
  await site?.t.destroy();
  site = undefined;
});

/** The site's settings as stored now, read as the super-admin. */
async function stored(s: Site): Promise<Record<string, string | null>> {
  const outcome = await runLocal(s, "settings.get", {}, s.ada);
  expect(outcome.status).toBe("done");
  return (outcome.result as { settings: Record<string, string | null> })
    .settings;
}

describe.each(getConfiguredTestDialects())("site settings (%s)", dialect => {
  it("changes the site's name as a change, and reads it back", async () => {
    site = await installSite(dialect);
    const planned = await runLocal(
      site,
      "settings.set",
      { key: "applicationName", value: "QA site" },
      site.ada,
      { dryRun: true }
    );
    expect(planned).toMatchObject({ status: "planned", exitCode: 0 });
    expect(planned.plan?.level).toBe("change");

    const done = await runLocal(
      site,
      "settings.set",
      { key: "applicationName", value: "QA site" },
      site.ada
    );
    expect(done).toMatchObject({
      status: "done",
      result: { key: "applicationName", value: "QA site" },
    });
    const one = await runLocal(
      site,
      "settings.get",
      { key: ["applicationName"] },
      site.ada
    );
    expect(one.result).toEqual({ settings: { applicationName: "QA site" } });
  });

  it("plans a sign-in or security setting as critical, and a dry run changes nothing", async () => {
    site = await installSite(dialect);
    const before = await stored(site);
    for (const [key, value] of [
      ["siteUrl", "https://corner.example"],
      ["adminEmail", "owner@corner.example"],
    ] as const) {
      const planned = await runLocal(
        site,
        "settings.set",
        { key, value },
        site.ada,
        { dryRun: true }
      );
      expect(planned, key).toMatchObject({ status: "planned", exitCode: 0 });
      expect(planned.plan?.level, key).toBe("critical");
    }
    expect(await stored(site)).toEqual(before);
  });

  it("refuses a person without update-settings, and one without read-settings, changing nothing", async () => {
    site = await installSite(dialect);
    const reader = await site.person("rea", "Rea", [["read", "settings"]]);
    const nobody = await site.person("nob", "Nob", [["read", "users"]]);
    const before = await stored(site);

    const set = await runLocal(
      site,
      "settings.set",
      { key: "applicationName", value: "Taken over" },
      reader
    );
    expect(set).toMatchObject({ status: "refused", exitCode: 2 });
    expect(codeOf(set)).toBe("ACTING_PERSON_NOT_PERMITTED");
    expect(await stored(site)).toEqual(before);

    const get = await runLocal(site, "settings.get", {}, nobody);
    expect(get).toMatchObject({ status: "refused", exitCode: 2 });
    expect(codeOf(get)).toBe("ACTING_PERSON_NOT_PERMITTED");

    // The control: what the reader holds, they may do.
    expect(await runLocal(site, "settings.get", {}, reader)).toMatchObject({
      status: "done",
    });
  });

  it("lets a person who may change the settings but not read them change one", async () => {
    site = await installSite(dialect);
    // A value the writer may not read, set by someone who may.
    await runLocal(
      site,
      "settings.set",
      { key: "applicationName", value: "Unread name" },
      site.ada
    );
    const writer = await site.person("wri", "Wri", [["update", "settings"]]);
    const planned = await runLocal(
      site,
      "settings.set",
      { key: "applicationName", value: "Written blind" },
      writer,
      { dryRun: true }
    );
    expect(planned).toMatchObject({ status: "planned", exitCode: 0 });
    // The plan shows nothing the writer may not read: not the value now, in
    // its steps or its target.
    expect(JSON.stringify(planned.plan)).not.toContain("Unread name");
    expect(planned.plan).toMatchObject({
      steps: ['Change applicationName to "Written blind".'],
    });
    const done = await runLocal(
      site,
      "settings.set",
      { key: "applicationName", value: "Written blind" },
      writer
    );
    expect(done).toMatchObject({ status: "done", exitCode: 0 });
    expect((await stored(site)).applicationName).toBe("Written blind");
  });

  it("asks the person's permission on every Direct API call, not only at the door", async () => {
    site = await installSite(dialect);
    await site.person("rea", "Rea", [["read", "settings"]]);
    const asReader = new Nextly({ user: { id: "rea" } });
    await expect(
      asReader.settings.update({ data: { applicationName: "Taken over" } })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect((await stored(site)).applicationName).not.toBe("Taken over");
    // The control: the read they hold.
    await expect(asReader.settings.get()).resolves.toBeDefined();
  });

  it("refuses a value the settings screen refuses, storing nothing", async () => {
    site = await installSite(dialect);
    const before = await stored(site);
    const outcome = await runLocal(
      site,
      "settings.set",
      { key: "siteUrl", value: "javascript:alert(1)" },
      site.ada
    );
    expect(outcome.status).toBe("failed");
    expect(codeOf(outcome)).toBe("VALIDATION_ERROR");
    expect(await stored(site)).toEqual(before);
  });
});
