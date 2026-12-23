/**
 * Comparing two sites' setup: each site describes itself (versions, plugins,
 * roles, how it sends email and webhooks, where its media is kept, as a
 * fingerprint), and the comparison lines the two up, marks what differs, and
 * warns when both keep their media in the same place.
 */
import { describe, expect, it } from "vitest";

import {
  compareSetup,
  siteSetupSummarySchema,
  type SiteSetupSummary,
} from "../diff/setup";

const PRODUCTION: SiteSetupSummary = {
  nextly: "0.0.2-alpha.106",
  schemaVersion: "20261201_init",
  environment: "production",
  plugins: [
    { name: "@nextlyhq/plugin-seo", version: "0.0.2-alpha.106" },
    { name: "@nextlyhq/plugin-form-builder", version: "0.0.2-alpha.106" },
  ],
  roles: ["admin", "editor", "super-admin"],
  email: { provider: { kind: "Resend" }, catchAllSet: false },
  webhooks: "normal",
  storage: {
    kind: "s3",
    fingerprint: "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  },
  changedDefaults: [],
};

const STAGING: SiteSetupSummary = {
  ...PRODUCTION,
  nextly: "0.0.2-alpha.107",
  schemaVersion: "20261215_tags",
  environment: "staging",
  plugins: [
    { name: "@nextlyhq/plugin-seo", version: "0.0.2-alpha.107" },
    { name: "@nextlyhq/plugin-ai", version: "0.0.2-alpha.107" },
  ],
  roles: ["admin", "super-admin", "translator"],
  email: { provider: { kind: "Resend" }, catchAllSet: true },
  webhooks: "one-by-one",
  storage: {
    kind: "s3",
    fingerprint: "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
  },
  changedDefaults: ["email"],
};

describe("compareSetup", () => {
  const diff = compareSetup(
    { site: "production", setup: PRODUCTION },
    { site: "staging", setup: STAGING }
  );
  const row = (fact: string) => diff.rows.find(each => each.fact === fact);

  it("lines up every fact, each side's value, and whether it differs", () => {
    expect(row("Nextly")).toEqual({
      fact: "Nextly",
      from: "0.0.2-alpha.106",
      to: "0.0.2-alpha.107",
      compared: true,
      differs: true,
    });
    expect(row("Schema version")).toMatchObject({ differs: true });
    expect(row("Environment")).toEqual({
      fact: "Environment",
      from: "production",
      to: "staging",
      compared: true,
      differs: true,
    });
    expect(row("Email provider")).toEqual({
      fact: "Email provider",
      from: "Resend",
      to: "Resend",
      compared: true,
      differs: false,
    });
    expect(row("Catch-all address")).toEqual({
      fact: "Catch-all address",
      from: "not set",
      to: "set",
      compared: true,
      differs: true,
    });
    expect(row("Webhooks")).toMatchObject({
      from: "normal",
      to: "one-by-one",
      differs: true,
    });
    expect(row("Changed defaults")).toMatchObject({
      from: "none",
      to: "email",
      differs: true,
    });
    expect(row("Storage")).toMatchObject({
      from: "s3",
      to: "s3",
      differs: false,
    });
  });

  it("gives each plugin its own row, by name, with a missing side as not installed", () => {
    expect(row("Plugin @nextlyhq/plugin-seo")).toMatchObject({
      from: "0.0.2-alpha.106",
      to: "0.0.2-alpha.107",
      differs: true,
    });
    expect(row("Plugin @nextlyhq/plugin-ai")).toMatchObject({
      from: "not installed",
      to: "0.0.2-alpha.107",
      differs: true,
    });
    expect(row("Plugin @nextlyhq/plugin-form-builder")).toMatchObject({
      from: "0.0.2-alpha.106",
      to: "not installed",
      differs: true,
    });
  });

  it("names the roles only one side has", () => {
    expect(row("Roles")).toMatchObject({
      from: "admin, editor, super-admin",
      to: "admin, super-admin, translator",
      differs: true,
    });
    expect(diff.roles).toEqual({
      onlyFrom: ["editor"],
      onlyTo: ["translator"],
    });
  });

  it("says roles are not readable on a side where the person may not read them, and compares none", () => {
    const unread = compareSetup(
      { site: "production", setup: PRODUCTION },
      { site: "staging", setup: { ...STAGING, roles: null } }
    );
    expect(unread.rows.find(each => each.fact === "Roles")).toEqual({
      fact: "Roles",
      from: "admin, editor, super-admin",
      to: "not readable",
      compared: false,
      differs: false,
    });
    expect(unread.roles).toEqual({ onlyFrom: [], onlyTo: [] });
    // A fact that could not be compared can't be called the same.
    expect(unread.same).toBe(false);
  });

  it("shows each fact a site withheld as not readable, compares none of them, and never as none", () => {
    const withheld = compareSetup(
      { site: "production", setup: PRODUCTION },
      {
        site: "staging",
        setup: {
          ...PRODUCTION,
          plugins: null,
          email: { provider: null, catchAllSet: false },
          storage: { kind: null, fingerprint: PRODUCTION.storage.fingerprint },
        },
      }
    );
    const byFact = Object.fromEntries(
      withheld.rows.map(each => [each.fact, each])
    );
    // The plugins as one row, since no plugin of the other side can be lined up.
    expect(
      withheld.rows.filter(each => each.fact.startsWith("Plugin"))
    ).toEqual([
      {
        fact: "Plugins",
        from: "@nextlyhq/plugin-form-builder, @nextlyhq/plugin-seo",
        to: "not readable",
        compared: false,
        differs: false,
      },
    ]);
    expect(byFact["Email provider"]).toMatchObject({
      from: "Resend",
      to: "not readable",
      compared: false,
    });
    expect(byFact.Storage).toMatchObject({
      from: "s3",
      to: "not readable",
      compared: false,
    });
    // The fingerprint still goes to a settings reader, so the shared-storage warning holds.
    expect(withheld.sharedStorage).toBe(true);
    expect(withheld.same).toBe(false);
  });

  it("tells none set up from withheld for the email provider", () => {
    const none = compareSetup(
      { site: "a", setup: PRODUCTION },
      {
        site: "b",
        setup: {
          ...PRODUCTION,
          email: { provider: { kind: null }, catchAllSet: false },
        },
      }
    );
    expect(
      none.rows.find(each => each.fact === "Email provider")
    ).toMatchObject({
      from: "Resend",
      to: "none",
      compared: true,
      differs: true,
    });
  });

  it("warns nothing for two sites keeping their media apart", () => {
    expect(diff.sharedStorage).toBe(false);
    expect(diff.warnings).toEqual([]);
    expect(diff.same).toBe(false);
  });

  it("warns when two sites keep their media in the same place", () => {
    const shared = compareSetup(
      { site: "production", setup: PRODUCTION },
      {
        site: "staging",
        setup: { ...STAGING, storage: { ...PRODUCTION.storage } },
      }
    );
    expect(shared.sharedStorage).toBe(true);
    expect(shared.warnings).toEqual([
      "production and staging keep their media in the same storage and folder: deleting a file on one deletes it for both.",
    ]);
  });

  it("can't tell, and says so, where a site has no storage fingerprint yet", () => {
    const unknown = compareSetup(
      { site: "production", setup: PRODUCTION },
      {
        site: "staging",
        setup: { ...STAGING, storage: { kind: "s3", fingerprint: null } },
      }
    );
    expect(unknown.sharedStorage).toBeNull();
    expect(unknown.warnings).toEqual([]);
  });

  it("says two sites set up alike are the same", () => {
    const alike = compareSetup(
      { site: "a", setup: PRODUCTION },
      {
        site: "b",
        setup: {
          ...PRODUCTION,
          roles: [...(PRODUCTION.roles ?? [])].reverse(),
          plugins: [...(PRODUCTION.plugins ?? [])].reverse(),
          storage: {
            kind: "s3",
            fingerprint: "sha256:cccccccccccccccccccccccccccccccc",
          },
        },
      }
    );
    expect(alike.rows.every(each => !each.differs)).toBe(true);
    expect(alike.same).toBe(true);
  });
});

describe("siteSetupSummarySchema", () => {
  it("drops anything a site sends beyond the facts compared, so it can't reach the output", () => {
    // A site on a later Nextly, or a damaged one, adds a field: it is not
    // carried into the comparison, so nothing secret can ride along.
    const parsed = siteSetupSummarySchema.parse({
      ...PRODUCTION,
      databaseUrl: "postgres://user:hunter2@db.example.com/live",
      email: { ...PRODUCTION.email, apiKey: "re_secret_key" },
      storage: { ...PRODUCTION.storage, secretAccessKey: "AKIA-secret" },
    });
    const text = JSON.stringify(parsed);
    expect(text).not.toContain("hunter2");
    expect(text).not.toContain("re_secret_key");
    expect(text).not.toContain("AKIA-secret");
    expect(parsed).toEqual(PRODUCTION);
  });
});
