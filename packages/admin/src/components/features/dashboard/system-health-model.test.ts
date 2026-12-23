/**
 * The System health card's facts, read from its answer: what each fact says
 * in each state, its chip and what to do about it; Search off production, by
 * what a page of the site was found to tell search engines; and the counting
 * rule the status line reads, with each fact on its own and together.
 */
import { describe, expect, it } from "vitest";

import { ROUTES } from "@admin/constants/routes";

// The address the scheduled-work fact links to lives with the actions that
// link to it too, imported here from where the model reads it.
import { SCHEDULED_WORK_DOCS } from "../background-jobs/scheduled-work-docs";

import {
  COULD_NOT_CHECK,
  HELD_UNREAD,
  ENCRYPTION_DOCS,
  MIGRATIONS_DOCS,
  PROXY_DOCS,
  healthSummary,
  pluginDetails,
  runtimeDetails,
  searchKeptOut,
  systemHealthFacts,
  type HealthFactId,
  type SearchCheck,
} from "./system-health-model";

const NOW = Date.parse("2026-10-30T10:00:00.000Z");

/** An install with nothing wrong, in production, on PostgreSQL over TLS. */
const HEALTHY = {
  version: "0.0.2-alpha.74",
  latest: { status: "latest", version: "0.0.2-alpha.74" },
  environment: { production: true },
  database: {
    dialect: "postgresql",
    serverVersion: "17.2",
    roundTripMs: 4,
    encryption: "encrypted",
    exposed: true,
  },
  migrations: { status: "ok", failed: 0, pending: 0 },
  schemaChanges: { failed: [], more: 0 },
  storage: { status: "ok", type: "vercel-blob" },
  email: { provider: "Resend" },
  jobs: { queued: 2, running: 0, failed: 0 },
  scheduledWork: {
    level: "none",
    lastPassStartedAt: "2026-10-30T09:57:00.000Z",
    missedReleases: 0,
  },
  runtime: { node: "24.11.0", next: "16.0.1", react: "19.2.0" },
  plugins: [{ name: "@nextlyhq/plugin-seo", version: "0.0.2-alpha.74" }],
};

/** One fact of the answer, by id. */
function factOf(data: unknown, id: HealthFactId) {
  const found = systemHealthFacts(data, NOW).find(item => item.id === id);
  if (found === undefined) throw new Error(`no ${id} fact`);
  return found;
}

const summaryOf = (data: unknown) =>
  healthSummary(systemHealthFacts(data, NOW));

describe("System health's facts", () => {
  it("draws the nine facts in order", () => {
    expect(systemHealthFacts(HEALTHY, NOW).map(item => item.id)).toEqual([
      "version",
      "environment",
      "database",
      "connection",
      "migrations",
      "storage",
      "email",
      "jobs",
      "scheduledWork",
    ]);
  });

  it("draws a healthy install as the prototype words it", () => {
    const said = systemHealthFacts(HEALTHY, NOW).map(item => [
      item.label,
      item.value,
      item.chip?.label,
    ]);
    expect(said).toEqual([
      ["Nextly", "0.0.2-alpha.74", "Latest"],
      ["Environment", "Production", undefined],
      ["Database", "PostgreSQL 17.2 · 4 ms", undefined],
      ["Connection", "Encrypted", "OK"],
      ["Migrations", "Up to date", undefined],
      ["Storage", "Vercel Blob", "OK"],
      ["Email", "Resend", "OK"],
      ["Background jobs", "2 queued · 0 failed (24 h)", undefined],
      ["Scheduled work", "Last ran 3m ago", "OK"],
    ]);
  });

  it("draws no connection for a database with nothing to encrypt", () => {
    const sqlite = {
      ...HEALTHY,
      database: {
        dialect: "sqlite",
        encryption: "not-applicable",
        exposed: false,
      },
    };
    expect(systemHealthFacts(sqlite, NOW).map(item => item.id)).not.toContain(
      "connection"
    );
    expect(factOf(sqlite, "database").value).toBe("SQLite");
  });

  describe("Nextly", () => {
    it("names a newer release in its channel as available, never as a problem", () => {
      const fact = factOf(
        { ...HEALTHY, latest: { status: "update", version: "0.0.2-alpha.75" } },
        "version"
      );
      expect(fact).toMatchObject({
        value: "0.0.2-alpha.74",
        chip: { label: "0.0.2-alpha.75 available", tone: "info" },
        problems: 0,
        warnings: 0,
      });
    });

    it.each([
      ["could not be checked", { status: "unknown" }],
      ["is absent", undefined],
      ["says update without a version", { status: "update" }],
    ])(
      "says couldn't check for updates, never Latest, when the check %s",
      (_case, latest) => {
        const fact = factOf({ ...HEALTHY, latest }, "version");
        expect(fact.value).toBe("0.0.2-alpha.74");
        expect(fact.note).toBe("Couldn't check for updates");
        expect(fact.chip).toBeUndefined();
        expect(fact.problems + fact.warnings).toBe(0);
      }
    );

    it("reads couldn't check when the answer carries no version", () => {
      expect(factOf({ ...HEALTHY, version: "" }, "version")).toMatchObject({
        value: COULD_NOT_CHECK,
        unread: true,
      });
    });
  });

  describe("Environment", () => {
    it.each([
      ["local", "Local"],
      ["staging", "Staging"],
      ["production", "Live"],
    ])(
      "names the %s environment in words, as the mark does: %s",
      (site, name) => {
        const fact = factOf(
          { ...HEALTHY, environment: { production: true, site } },
          "environment"
        );
        expect(fact.value).toBe(name);
        expect(fact.environment).toEqual({
          environment: site,
          label: null,
          held: false,
        });
      }
    );

    it("names the environment with the site's label beside it, the colour still the environment's", () => {
      const fact = factOf(
        {
          ...HEALTHY,
          environment: { production: false, site: "staging", label: "QA box" },
        },
        "environment"
      );
      expect(fact.value).toBe("Staging · QA box");
      expect(fact.environment).toEqual({
        environment: "staging",
        label: "QA box",
        held: false,
      });
    });

    it("names a held environment held, and a bad NEXTLY_ENV no environment", () => {
      const heldOn = (reason: Record<string, unknown>) =>
        factOf(
          {
            ...HEALTHY,
            environment: { production: true, site: "production" },
            held: { held: true, reason },
          },
          "environment"
        );
      expect(
        heldOn({
          kind: "differs-from-stamp",
          stamped: "local",
          environment: "production",
        })
      ).toMatchObject({
        value: "Live",
        environment: { environment: "production", held: true },
        problems: 1,
      });
      expect(
        heldOn({
          kind: "unknown-environment-value",
          value: "prod",
          allowed: ["local", "staging", "production"],
        })
      ).toMatchObject({
        value: "No environment",
        environment: { environment: null, held: true },
      });
    });

    it("is the site's own name for the deployment, else production or development, where the environment could not be read", () => {
      expect(
        factOf(
          { ...HEALTHY, environment: { production: true, label: "Staging" } },
          "environment"
        ).value
      ).toBe("Staging");
      expect(
        factOf(
          { ...HEALTHY, environment: { production: false } },
          "environment"
        ).value
      ).toBe("Development");
      expect(factOf({ ...HEALTHY, environment: {} }, "environment").value).toBe(
        COULD_NOT_CHECK
      );
    });

    it("while the site is held, is a problem: a red Held chip and why, the value unchanged", () => {
      const held = factOf(
        {
          ...HEALTHY,
          held: {
            held: true,
            reason: {
              kind: "differs-from-stamp",
              stamped: "production",
              environment: "staging",
            },
          },
        },
        "environment"
      );
      expect(held).toMatchObject({
        value: "Production",
        chip: { label: "Held", tone: "destructive" },
        detail: "This database was stamped live. Email and webhooks wait.",
        problems: 1,
      });
    });

    it("names a bad NEXTLY_ENV as the banner does", () => {
      expect(
        factOf(
          {
            ...HEALTHY,
            held: {
              held: true,
              reason: {
                kind: "unknown-environment-value",
                value: "prod",
                allowed: ["local", "staging", "production"],
              },
            },
          },
          "environment"
        ).detail
      ).toBe("NEXTLY_ENV is “prod”, which isn't an environment.");
    });

    it.each([
      ["not held", { held: false }],
      [
        "a reason this admin can't read",
        { held: true, reason: { kind: "later" } },
      ],
    ])("has no Held item when %s", (_, held) => {
      const fact = factOf({ ...HEALTHY, held }, "environment");
      expect(fact.chip).toBeUndefined();
      expect(fact.note).toBeUndefined();
      expect(fact.problems).toBe(0);
    });

    it("says so when whether the site is held could not be read, and counts nothing", () => {
      const fact = factOf({ ...HEALTHY, held: null }, "environment");
      expect(fact).toMatchObject({ value: "Production", note: HELD_UNREAD });
      expect(fact.chip).toBeUndefined();
      expect(fact.problems).toBe(0);
    });
  });

  describe("Connection", () => {
    const connection = (database: Record<string, unknown>) =>
      factOf(
        { ...HEALTHY, database: { ...HEALTHY.database, ...database } },
        "connection"
      );

    it("is a danger in production to another machine when not encrypted, with how to fix it", () => {
      expect(connection({ encryption: "unencrypted" })).toMatchObject({
        value: "Not encrypted",
        chip: { label: "Risk", tone: "destructive" },
        actions: [
          { label: "How to fix", href: ENCRYPTION_DOCS, external: true },
        ],
        problems: 1,
        warnings: 0,
      });
    });

    it("is said and not counted when not encrypted but not exposed", () => {
      expect(
        connection({ encryption: "unencrypted", exposed: false })
      ).toMatchObject({
        value: "Not encrypted",
        actions: [],
        problems: 0,
        warnings: 0,
      });
    });

    it.each([
      ["unknown", "unknown"],
      ["absent", undefined],
      ["a value this admin does not know", "partly"],
    ])(
      "reads couldn't check with a warning, never encrypted, when encryption is %s",
      (_case, encryption) => {
        const fact = connection({ encryption, exposed: false });
        expect(fact).toMatchObject({
          value: COULD_NOT_CHECK,
          chip: { tone: "warning" },
          actions: [],
          problems: 0,
          warnings: 1,
        });
      }
    );

    it("offers how to fix a connection it could not check where it is exposed", () => {
      expect(connection({ encryption: "unknown" }).actions).toEqual([
        { label: "How to fix", href: ENCRYPTION_DOCS, external: true },
      ]);
    });
  });

  describe("Database", () => {
    it("shows a slow response and never counts it", () => {
      const fact = factOf(
        { ...HEALTHY, database: { ...HEALTHY.database, roundTripMs: 2400 } },
        "database"
      );
      expect(fact.value).toBe("PostgreSQL 17.2 · 2400 ms");
      expect(fact.problems + fact.warnings).toBe(0);
    });
  });

  describe("Migrations", () => {
    it("reads N pending as a problem, with how to resolve it", () => {
      expect(
        factOf(
          {
            ...HEALTHY,
            migrations: { status: "pending", failed: 0, pending: 2 },
          },
          "migrations"
        )
      ).toMatchObject({
        value: "2 pending",
        chip: { label: "Pending", tone: "destructive" },
        actions: [{ label: "How to resolve", href: MIGRATIONS_DOCS }],
        problems: 1,
      });
    });

    it("reads failed for a migration and a schema change, two problems, linking each", () => {
      expect(
        factOf(
          {
            ...HEALTHY,
            migrations: { status: "failed", failed: 1, pending: 0 },
            schemaChanges: {
              failed: [{ slug: "posts", label: "Posts" }],
              more: 2,
            },
          },
          "migrations"
        )
      ).toMatchObject({
        value: "Failed",
        chip: { label: "Failed", tone: "destructive" },
        actions: [
          { label: "How to resolve", href: MIGRATIONS_DOCS, external: true },
          { label: "Fix Posts", href: "/admin/builder/collections/posts" },
          { label: "2 more", href: "/admin/builder/collections" },
        ],
        problems: 2,
      });
    });

    it.each([
      ["absent", { ...HEALTHY, migrations: undefined }],
      ["an unknown status", { ...HEALTHY, migrations: { status: "later" } }],
      [
        "without a schema-change result",
        { ...HEALTHY, schemaChanges: undefined },
      ],
      [
        "with a malformed count of more",
        { ...HEALTHY, schemaChanges: { failed: [], more: -1 } },
      ],
    ])(
      "reads couldn't check, never up to date, when it is %s",
      (_case, data) => {
        expect(factOf(data, "migrations")).toMatchObject({
          value: COULD_NOT_CHECK,
          unread: true,
          problems: 0,
          warnings: 0,
        });
      }
    );
  });

  describe("Storage", () => {
    it("reads when its last write failed, why and where, as a problem linking the media library", () => {
      expect(
        factOf(
          {
            ...HEALTHY,
            storage: {
              status: "failed",
              type: "s3",
              failedAt: "2026-10-30T09:55:00.000Z",
              adapter: "s3",
              reason: "The storage service could not be reached.",
            },
          },
          "storage"
        )
      ).toMatchObject({
        value: "Last write failed 5m ago",
        chip: { label: "Failed", tone: "destructive" },
        detail: "The storage service could not be reached. · s3",
        actions: [{ label: "Open media", href: "/admin/media" }],
        problems: 1,
      });
    });

    it("reads couldn't check for a status it does not know", () => {
      expect(
        factOf({ ...HEALTHY, storage: { status: "degraded" } }, "storage").value
      ).toBe(COULD_NOT_CHECK);
    });
  });

  describe("Email", () => {
    it("is a warning when none is set up in production, offering to set one up", () => {
      expect(
        factOf({ ...HEALTHY, email: { provider: null } }, "email")
      ).toMatchObject({
        value: "Not set up",
        chip: { tone: "warning" },
        // The Sending tab of Email, which lives under Settings.
        actions: [{ label: "Set up", href: ROUTES.EMAIL_SENDING }],
        warnings: 1,
      });
    });

    it("is said and not counted when none is set up in development", () => {
      expect(
        factOf(
          {
            ...HEALTHY,
            environment: { production: false },
            email: { provider: null },
          },
          "email"
        )
      ).toMatchObject({
        value: "Not set up",
        note: "Written to the server log",
        warnings: 0,
      });
    });

    it("reads couldn't check, and counts nothing, when it could not be read", () => {
      expect(factOf({ ...HEALTHY, email: null }, "email")).toMatchObject({
        value: COULD_NOT_CHECK,
        warnings: 0,
      });
    });
  });

  describe("a default the site's config changed", () => {
    /** A staging or local site whose config changed `changed`. */
    const changedOn = (environment: string, changed: string[]) => ({
      ...HEALTHY,
      environment: { production: true },
      changedDefaults: { environment, changed },
    });

    it("says email is sent normally, changed in config, with the default it replaced, counting nothing", () => {
      expect(factOf(changedOn("staging", ["email"]), "email")).toEqual({
        id: "email",
        label: "Email",
        value: "Resend · sent normally (changed in config)",
        chip: { label: "Changed", tone: "info" },
        detail:
          "A staging site sends all email, staff email included, to the test inbox unless its config says otherwise.",
        actions: [],
        problems: 0,
        warnings: 0,
      });
      expect(factOf(changedOn("local", ["email"]), "email")).toMatchObject({
        value: "Resend · sent normally (changed in config)",
        detail:
          "A local site writes email to the log unless its config says otherwise.",
      });
    });

    it("says the change where no provider is set up, never that email is sent", () => {
      const data = {
        ...changedOn("staging", ["email"]),
        environment: { production: false },
        email: { provider: null },
      };
      expect(factOf(data, "email")).toEqual({
        id: "email",
        label: "Email",
        value: "Not set up",
        note: "Written to the server log",
        chip: { label: "Changed", tone: "info" },
        detail:
          "A staging site sends all email, staff email included, to the test inbox unless its config says otherwise.",
        actions: [],
        problems: 0,
        warnings: 0,
      });
    });

    it("draws a Webhooks fact after Email only where webhooks were changed, in the same form", () => {
      const facts = systemHealthFacts(changedOn("staging", ["webhooks"]), NOW);
      expect(facts.map(item => item.id)).toEqual([
        "version",
        "environment",
        "database",
        "connection",
        "migrations",
        "storage",
        "email",
        "webhooks",
        "jobs",
        "scheduledWork",
      ]);
      expect(factOf(changedOn("staging", ["webhooks"]), "webhooks")).toEqual({
        id: "webhooks",
        label: "Webhooks",
        value: "Sent normally (changed in config)",
        chip: { label: "Changed", tone: "info" },
        detail:
          "A staging site sends a webhook only where it is switched on unless its config says otherwise.",
        actions: [],
        problems: 0,
        warnings: 0,
      });
      expect(factOf(changedOn("local", ["webhooks"]), "webhooks").detail).toBe(
        "A local site sends no webhooks unless its config says otherwise."
      );
      // The email fact stays as it is where only webhooks changed.
      expect(factOf(changedOn("staging", ["webhooks"]), "email").value).toBe(
        "Resend"
      );
    });

    it("draws no change on production, where nothing can change, nor for an answer without it", () => {
      for (const data of [
        changedOn("production", ["email", "webhooks"]),
        HEALTHY,
        { ...HEALTHY, changedDefaults: null },
      ]) {
        expect(factOf(data, "email").value).toBe("Resend");
        expect(
          systemHealthFacts(data, NOW).some(item => item.id === "webhooks")
        ).toBe(false);
      }
    });
  });

  describe("Search", () => {
    /** A site in `environment`, with what search engines are told there. */
    const site = (environment: string, indexing: string) => ({
      ...HEALTHY,
      environment: { production: false },
      search: { environment, indexing },
    });
    const searchOf = (data: unknown, check?: SearchCheck) =>
      systemHealthFacts(data, NOW, check).find(item => item.id === "search");

    it("is not drawn on production, whatever a page said, nor for an answer without it", () => {
      for (const check of [
        undefined,
        "noindex",
        "indexable",
        "checking",
        "unread",
      ] as const) {
        expect(searchOf(site("production", "normal"), check)).toBeUndefined();
        expect(searchOf(HEALTHY, check)).toBeUndefined();
      }
    });

    it("comes after Email off production", () => {
      expect(
        systemHealthFacts(
          site("staging", "noindex-no-sitemap"),
          NOW,
          "noindex"
        ).map(item => item.id)
      ).toEqual([
        "version",
        "environment",
        "database",
        "connection",
        "migrations",
        "storage",
        "email",
        "search",
        "jobs",
        "scheduledWork",
      ]);
    });

    it.each([
      ["staging", "noindex-no-sitemap"],
      ["local", "noindex"],
    ])(
      "on a %s site whose pages don't ask search engines to stay away, warns that they can be indexed, with how to add the Proxy",
      (environment, indexing) => {
        expect(searchOf(site(environment, indexing), "indexable")).toEqual({
          id: "search",
          label: "Search",
          value: "Pages can be indexed",
          chip: { label: "Warning", tone: "warning" },
          detail: `The site's Proxy isn't installed, so pages of this ${environment} site don't tell search engines to stay away.`,
          actions: [
            {
              label: "Add the Proxy",
              href: PROXY_DOCS,
              external: true,
              icon: "external",
            },
          ],
          problems: 0,
          warnings: 1,
        });
        expect(
          healthSummary(
            systemHealthFacts(site(environment, indexing), NOW, "indexable")
          ).text
        ).toBe("1 thing to check");
      }
    );

    it("says hidden from search engines where a page asks them to stay away, and counts nothing", () => {
      expect(
        searchOf(site("staging", "noindex-no-sitemap"), "noindex")
      ).toMatchObject({
        value: "Hidden from search engines",
        chip: { label: "OK", tone: "success" },
        actions: [],
        warnings: 0,
      });
    });

    it("says it is checking until a page answers, and counts nothing", () => {
      for (const check of [undefined, "checking"] as const) {
        expect(searchOf(site("staging", "noindex"), check)).toMatchObject({
          value: "Checking…",
          warnings: 0,
        });
      }
    });

    it("reads couldn't check where no page could be asked, or the answer could not be read", () => {
      for (const fact of [
        searchOf(site("staging", "noindex"), "unread"),
        searchOf({ ...HEALTHY, search: null }, "indexable"),
      ]) {
        expect(fact).toMatchObject({
          value: COULD_NOT_CHECK,
          unread: true,
          warnings: 0,
        });
      }
    });

    it("asks a page only where search engines are asked to stay away", () => {
      expect(searchKeptOut(site("staging", "noindex-no-sitemap"))).toBe(true);
      expect(searchKeptOut(site("local", "noindex"))).toBe(true);
      expect(searchKeptOut(site("production", "normal"))).toBe(false);
      expect(searchKeptOut(HEALTHY)).toBe(false);
      expect(searchKeptOut({ ...HEALTHY, search: null })).toBeNull();
    });
  });

  describe("Background jobs", () => {
    it("is a warning when jobs failed in the last 24 hours; queued jobs are only said", () => {
      expect(
        factOf(
          { ...HEALTHY, jobs: { queued: 40, running: 1, failed: 3 } },
          "jobs"
        )
      ).toMatchObject({
        value: "40 queued · 3 failed (24 h)",
        chip: { label: "Failed", tone: "warning" },
        warnings: 1,
      });
      expect(factOf(HEALTHY, "jobs").warnings).toBe(0);
    });

    it("reads couldn't check when they could not be counted", () => {
      expect(factOf({ ...HEALTHY, jobs: null }, "jobs").value).toBe(
        COULD_NOT_CHECK
      );
    });
  });

  describe("Scheduled work", () => {
    const work = (scheduledWork: unknown) =>
      factOf({ ...HEALTHY, scheduledWork }, "scheduledWork");
    const HOW_TO_FIX = [
      { label: "How to fix", href: SCHEDULED_WORK_DOCS, external: true },
    ];

    it("is a warning while late, saying when it last ran, with the setup guide", () => {
      expect(
        work({
          level: "late",
          lastPassStartedAt: "2026-10-30T09:18:00.000Z",
          missedReleases: 0,
        })
      ).toMatchObject({
        value: "Last ran 42m ago",
        chip: { label: "Late", tone: "warning" },
        actions: HOW_TO_FIX,
        problems: 0,
        warnings: 1,
      });
      expect(
        work({ level: "late", lastPassStartedAt: null, missedReleases: 0 })
          .value
      ).toBe("Never ran");
    });

    it("is a problem once a scheduled release was missed, saying how many", () => {
      const fact = work({
        level: "not-running",
        lastPassStartedAt: null,
        missedReleases: 2,
      });
      expect(fact).toMatchObject({
        value: "Never ran",
        chip: { label: "Not running", tone: "destructive" },
        detail: "2 scheduled releases missed",
        actions: HOW_TO_FIX,
        problems: 1,
        warnings: 0,
      });
      expect(
        work({
          level: "not-running",
          lastPassStartedAt: null,
          missedReleases: 1,
        }).detail
      ).toBe("1 scheduled release missed");
    });

    it("reports nothing when the server says nothing is due, however long ago it ran", () => {
      // The level is the server's: a pass a day ago with nothing waiting is
      // not late, and the card does not work it out again from the time.
      expect(
        work({
          level: "none",
          lastPassStartedAt: "2026-10-29T10:00:00.000Z",
          missedReleases: 0,
        })
      ).toMatchObject({
        value: "Last ran 1d ago",
        chip: { label: "OK" },
        problems: 0,
        warnings: 0,
        actions: [],
      });
      expect(
        work({ level: "none", lastPassStartedAt: null, missedReleases: 0 })
      ).toMatchObject({ value: "Never ran", problems: 0, warnings: 0 });
      expect(
        work({ level: "none", lastPassStartedAt: null, missedReleases: 0 })
      ).not.toHaveProperty("chip");
    });

    it.each([
      ["could not be read", null],
      [
        "has a level it does not know",
        { level: "soon", lastPassStartedAt: null },
      ],
      ["has no last pass", { level: "late" }],
    ])(
      "reads couldn't check, counting nothing, when it %s",
      (_case, answer) => {
        expect(work(answer)).toMatchObject({
          value: COULD_NOT_CHECK,
          unread: true,
          problems: 0,
          warnings: 0,
        });
      }
    );
  });
});

describe("the status line's counting rule", () => {
  /** Each fact that counts, on its own, and what it counts as. */
  const ALONE: [string, Record<string, unknown>, "problem" | "warning"][] = [
    [
      "a held site",
      { held: { held: true, reason: { kind: "stamp-unreadable" } } },
      "problem",
    ],
    [
      "a pending migration",
      { migrations: { status: "pending", failed: 0, pending: 1 } },
      "problem",
    ],
    [
      "a failed migration",
      { migrations: { status: "failed", failed: 1, pending: 0 } },
      "problem",
    ],
    [
      "a failed schema change",
      {
        schemaChanges: { failed: [{ slug: "posts", label: "Posts" }], more: 0 },
      },
      "problem",
    ],
    [
      "a failed storage write",
      { storage: { status: "failed", adapter: "s3" } },
      "problem",
    ],
    [
      "an unencrypted connection to another machine in production",
      { database: { ...HEALTHY.database, encryption: "unencrypted" } },
      "problem",
    ],
    [
      "a connection whose encryption could not be read",
      { database: { ...HEALTHY.database, encryption: "unknown" } },
      "warning",
    ],
    [
      "jobs failed in the last 24 hours",
      { jobs: { queued: 0, running: 0, failed: 1 } },
      "warning",
    ],
    [
      "no email provider in production",
      { email: { provider: null } },
      "warning",
    ],
    [
      "scheduled work that is late",
      {
        scheduledWork: {
          level: "late",
          lastPassStartedAt: null,
          missedReleases: 0,
        },
      },
      "warning",
    ],
    [
      "scheduled work that isn't running",
      {
        scheduledWork: {
          level: "not-running",
          lastPassStartedAt: null,
          missedReleases: 1,
        },
      },
      "problem",
    ],
  ];

  it("reads everything is working with neither", () => {
    expect(summaryOf(HEALTHY)).toEqual({
      problems: 0,
      warnings: 0,
      text: "Everything is working",
      tone: "success",
    });
  });

  it.each(ALONE)("counts %s on its own", (_case, change, kind) => {
    expect(summaryOf({ ...HEALTHY, ...change })).toEqual(
      kind === "problem"
        ? {
            problems: 1,
            warnings: 0,
            text: "1 problem needs attention",
            tone: "destructive",
          }
        : {
            problems: 0,
            warnings: 1,
            text: "1 thing to check",
            tone: "warning",
          }
    );
  });

  it("counts every fact together", () => {
    const everything = ALONE.reduce<Record<string, unknown>>(
      (data, [, change]) => ({ ...data, ...change }),
      { ...HEALTHY }
    );
    // The database's two cases cannot both hold, and the migrations' two are
    // one line, as are scheduled work's: one of each is in `everything`, as
    // the last listed wins.
    expect(summaryOf(everything)).toEqual({
      problems: 5,
      warnings: 3,
      text: "5 problems need attention · 3 things to check",
      tone: "destructive",
    });
  });

  it("counts problems and warnings in the plural, each part on its own", () => {
    expect(
      summaryOf({
        ...HEALTHY,
        migrations: { status: "failed", failed: 1, pending: 0 },
        storage: { status: "failed" },
      }).text
    ).toBe("2 problems need attention");
    expect(
      summaryOf({
        ...HEALTHY,
        jobs: { queued: 0, running: 0, failed: 2 },
        email: { provider: null },
      }).text
    ).toBe("2 things to check");
  });

  it("never counts an available update, a slow database, queued jobs or a fact it could not read", () => {
    expect(
      summaryOf({
        ...HEALTHY,
        latest: { status: "update", version: "0.0.2-alpha.80" },
        database: { ...HEALTHY.database, roundTripMs: 5000 },
        jobs: { queued: 900, running: 4, failed: 0 },
        email: null,
        storage: { status: "later" },
      })
    ).toMatchObject({
      problems: 0,
      warnings: 0,
      text: "Everything is working",
    });
  });
});

describe("Details", () => {
  it("lists the runtime, and couldn't check for a version it was not given", () => {
    expect(runtimeDetails(HEALTHY)).toEqual([
      { name: "Node", value: "24.11.0" },
      { name: "Next.js", value: "16.0.1" },
      { name: "React", value: "19.2.0" },
    ]);
    expect(runtimeDetails({ runtime: { node: "24.11.0" } })[1]).toEqual({
      name: "Next.js",
      value: COULD_NOT_CHECK,
    });
  });

  it("lists each plugin by name, without Nextly's scope, and version", () => {
    expect(
      pluginDetails({
        plugins: [
          ...HEALTHY.plugins,
          { name: "acme-plugin", version: "1.0.0" },
          { name: 3 },
        ],
      })
    ).toEqual([
      { name: "plugin-seo", value: "0.0.2-alpha.74" },
      { name: "acme-plugin", value: "1.0.0" },
    ]);
  });
});
