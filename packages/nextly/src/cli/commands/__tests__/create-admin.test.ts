/**
 * `nextly users:create-admin`: the first administrator is created under the
 * setup claim and only while nobody is administrator, the password comes from
 * the environment or a prompt and is held to setup's rules, and there is no
 * password argument. The site's usage-data switch is stored under the same
 * claim, after every refusal and before the account, and one line says where
 * it stands. The database steps are covered on every dialect in
 * `create-admin.integration.test.ts`, and the switch as a real run stores it
 * in `users-create-usage-data.integration.test.ts`.
 */
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { databaseTarget } from "../../database-target";
import { heldOnThisMachine } from "../../local-owner/choice-store";
import type { CommandContext } from "../../program";
import { ADMIN_PASSWORD_ENV, CREATE_ADMIN_COMMAND } from "../command-words";
import {
  createFirstAdministrator,
  readAdminPassword,
  runCreateAdmin,
  type CreateAdminIo,
  type FirstAdminSetup,
} from "../create-admin";
import { registerCreateAdminCommand } from "../create-admin.command";

const STRONG = "Correct-Horse-Battery-9";

const DETAILS = {
  email: "ada@example.com",
  name: "Ada",
  password: STRONG,
  shareUsageData: true,
};

/** The usage-data lines, word for word: on, and off. */
const USAGE_ON =
  "Usage data is on for this site. Turn it off in Settings › General › Usage data, or set NEXTLY_TELEMETRY_DISABLED=1 on the server.";
const USAGE_OFF =
  "Usage data is off for this site, as you chose. Turn it on in Settings › General › Usage data.";

/** What the command printed on standard error, where a refusal's error shape goes. */
let stderr: string[] = [];
/** What the command printed on standard output itself: the sign-in link. */
let stdout: string[] = [];
beforeEach(() => {
  stderr = [];
  stdout = [];
  vi.spyOn(console, "error").mockImplementation((message: unknown) => {
    stderr.push(String(message));
  });
  vi.spyOn(console, "log").mockImplementation((message: unknown) => {
    stdout.push(String(message));
  });
});
afterEach(() => {
  vi.restoreAllMocks();
});

/** A setup whose every step is recorded, in order. */
function recordingSetup(
  over: Partial<FirstAdminSetup> = {}
): FirstAdminSetup & { steps: string[] } {
  const steps: string[] = [];
  return {
    steps,
    claim: vi.fn(async () => {
      steps.push("claim");
      return { release: () => void steps.push("release") };
    }),
    administratorExists: vi.fn(async () => {
      steps.push("check");
      return false;
    }),
    accountExists: vi.fn(async () => {
      steps.push("email");
      return false;
    }),
    createAdministrator: vi.fn(async () => {
      steps.push("create");
      return "created" as const;
    }),
    storeUsageData: vi.fn(async (_enabled: boolean) => {
      steps.push("usage");
    }),
    spendSetupToken: vi.fn(async () => void steps.push("spend")),
    pendingFirstAdmin: vi.fn(async () => {
      steps.push("pending");
      return "user-1";
    }),
    issueLink: vi.fn(async () => {
      steps.push("link");
      return { token: "tok-1", expiresAt: new Date("2026-12-08T13:00:00Z") };
    }),
    ...over,
  };
}

function context(): CommandContext & {
  logger: {
    error: ReturnType<typeof vi.fn>;
    success: ReturnType<typeof vi.fn>;
  };
} {
  return {
    logger: {
      error: vi.fn(),
      success: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      getOptions: () => ({ noColor: true }),
    },
    options: {},
    cwd: "/app",
  } as unknown as CommandContext & {
    logger: {
      error: ReturnType<typeof vi.fn>;
      success: ReturnType<typeof vi.fn>;
    };
  };
}

function io(over: Partial<CreateAdminIo> = {}): CreateAdminIo & {
  connect: ReturnType<typeof vi.fn>;
} {
  const setup = recordingSetup();
  return {
    env: {},
    interactive: false,
    askSecret: vi.fn(async () => null),
    ask: vi.fn(async () => null),
    usageDataStart: vi.fn(async () => true),
    connect: vi.fn(async () => ({ setup, close: async () => undefined })),
    database: () => LOCAL,
    databaseUrl: "file:/app/data/nextly.db",
    ...over,
  } as CreateAdminIo & { connect: ReturnType<typeof vi.fn> };
}

/** A database on this machine, as the run's first line reads one. */
const LOCAL = {
  kind: "sqlite",
  dialect: "SQLite",
  target: "/app/data/nextly.db",
  place: "local",
} as const;

/** A database elsewhere: the case where the command must not create the first administrator. */
const LIVE = {
  kind: "server",
  dialect: "PostgreSQL",
  target: "db.example.invalid:5432/x",
  place: "live",
} as const;

/** Every line the run wrote: the logger's, the error shape's and standard output's. */
function everythingPrinted(ctx: ReturnType<typeof context>): string {
  const logged = ["success", "info", "warn", "error"].flatMap(level =>
    (
      (ctx.logger as unknown as Record<string, ReturnType<typeof vi.fn>>)[level]
        ?.mock.calls ?? []
    ).map(call => call.map(String).join(" "))
  );
  return [...logged, ...stderr, ...stdout].join("\n");
}

describe("createFirstAdministrator", () => {
  it("creates the administrator under the claim, then spends the setup token, then releases", async () => {
    const setup = recordingSetup();
    expect(await createFirstAdministrator(setup, DETAILS)).toBe("created");
    expect(setup.steps).toEqual([
      "claim",
      "check",
      "email",
      "usage",
      "create",
      "spend",
      "release",
    ]);
    expect(setup.createAdministrator).toHaveBeenCalledWith(DETAILS);
    expect(setup.storeUsageData).toHaveBeenCalledWith(true);
  });

  it("stores the usage-data switch as the details say, off included", async () => {
    const setup = recordingSetup();
    expect(
      await createFirstAdministrator(setup, {
        ...DETAILS,
        shareUsageData: false,
      })
    ).toBe("created");
    expect(setup.storeUsageData).toHaveBeenCalledTimes(1);
    expect(setup.storeUsageData).toHaveBeenCalledWith(false);
  });

  it("fails with no account made when the usage-data switch cannot be stored", async () => {
    const setup = recordingSetup({
      storeUsageData: vi.fn(async () => {
        throw new Error("nextly_meta went away");
      }),
    });
    await expect(createFirstAdministrator(setup, DETAILS)).rejects.toThrow(
      "nextly_meta went away"
    );
    expect(setup.createAdministrator).not.toHaveBeenCalled();
    expect(setup.spendSetupToken).not.toHaveBeenCalled();
    expect(setup.steps.at(-1)).toBe("release");
  });

  it("refuses, creating nothing, once an administrator exists", async () => {
    const setup = recordingSetup({
      administratorExists: vi.fn(async () => true),
    });
    expect(await createFirstAdministrator(setup, DETAILS)).toBe(
      "administrator-exists"
    );
    expect(setup.createAdministrator).not.toHaveBeenCalled();
    expect(setup.spendSetupToken).not.toHaveBeenCalled();
    // A refused run leaves the site's switch as it was.
    expect(setup.storeUsageData).not.toHaveBeenCalled();
    expect(setup.steps).toContain("release");
  });

  it("refuses, creating nothing, an email that already belongs to an account", async () => {
    const setup = recordingSetup({ accountExists: vi.fn(async () => true) });
    expect(await createFirstAdministrator(setup, DETAILS)).toBe("email-in-use");
    expect(setup.accountExists).toHaveBeenCalledWith(DETAILS.email);
    expect(setup.createAdministrator).not.toHaveBeenCalled();
    expect(setup.storeUsageData).not.toHaveBeenCalled();
    expect(setup.spendSetupToken).not.toHaveBeenCalled();
    expect(setup.steps.at(-1)).toBe("release");
  });

  it("refuses, asking nothing more, while another setup holds the claim", async () => {
    const setup = recordingSetup({ claim: vi.fn(async () => null) });
    expect(await createFirstAdministrator(setup, DETAILS)).toBe(
      "setup-in-progress"
    );
    expect(setup.administratorExists).not.toHaveBeenCalled();
    expect(setup.createAdministrator).not.toHaveBeenCalled();
    expect(setup.storeUsageData).not.toHaveBeenCalled();
  });

  it.each(["administrator-exists", "email-in-use"] as const)(
    "reports creation's own refusal (%s), spending no token",
    async refusal => {
      // The checks passed, and creation still refused: an administrator or
      // an account appeared between them and the insert.
      const setup = recordingSetup({
        createAdministrator: vi.fn(async () => refusal),
      });
      expect(await createFirstAdministrator(setup, DETAILS)).toBe(refusal);
      expect(setup.spendSetupToken).not.toHaveBeenCalled();
      expect(setup.steps.at(-1)).toBe("release");
    }
  );

  it("releases the claim when creating fails", async () => {
    const setup = recordingSetup({
      createAdministrator: vi.fn(async () => {
        throw new Error("database went away");
      }),
    });
    await expect(createFirstAdministrator(setup, DETAILS)).rejects.toThrow(
      "database went away"
    );
    expect(setup.steps.at(-1)).toBe("release");
    expect(setup.spendSetupToken).not.toHaveBeenCalled();
  });
});

describe("readAdminPassword", () => {
  it("takes the environment variable without asking", async () => {
    const asked = io({
      env: { [ADMIN_PASSWORD_ENV]: STRONG },
      interactive: true,
    });
    expect(await readAdminPassword(asked)).toBe(STRONG);
    expect(asked.askSecret).not.toHaveBeenCalled();
  });

  it("asks twice at a terminal, and takes the answer when both agree", async () => {
    const asked = io({
      interactive: true,
      askSecret: vi.fn(async () => STRONG),
    });
    expect(await readAdminPassword(asked)).toBe(STRONG);
    expect(asked.askSecret).toHaveBeenCalledTimes(2);
  });

  it("answers undefined when the two answers differ", async () => {
    const answers = [STRONG, `${STRONG}x`];
    const asked = io({
      interactive: true,
      askSecret: vi.fn(async () => answers.shift() ?? null),
    });
    expect(await readAdminPassword(asked)).toBeUndefined();
  });

  it("answers null with no variable and no terminal to ask at", async () => {
    expect(await readAdminPassword(io())).toBeNull();
  });
});

describe("runCreateAdmin", () => {
  it("creates the administrator from flags and the environment", async () => {
    const ctx = context();
    const run = io({ env: { [ADMIN_PASSWORD_ENV]: STRONG } });
    const code = await runCreateAdmin(
      { email: DETAILS.email, name: DETAILS.name },
      ctx,
      run
    );
    expect(code).toBe(0);
    expect(ctx.logger.success).toHaveBeenCalledWith(
      expect.stringContaining(DETAILS.email)
    );
  });

  it("refuses a weak password, once the connect has published the configured minimum", async () => {
    const ctx = context();
    const run = io({ env: { [ADMIN_PASSWORD_ENV]: "short" } });
    const code = await runCreateAdmin(
      { email: DETAILS.email, name: DETAILS.name },
      ctx,
      run
    );
    // The connect loads the install's config, which publishes the minimum
    // the rule judges against — so a weak password is refused after it, not
    // before.
    expect(run.connect).toHaveBeenCalled();
    expect(code).toBe(1);
    expect(stderr.join("\n")).toContain("That password is too weak");
    expect(stderr.join("\n")).toContain("(ADMIN_PASSWORD_TOO_WEAK)");
  });

  it("with no password to be had, creates the administrator with none and prints a one-time link", async () => {
    const ctx = context();
    const setup = recordingSetup();
    const run = io({
      connect: vi.fn(async () => ({ setup, close: async () => undefined })),
    });
    const code = await runCreateAdmin({ email: DETAILS.email }, ctx, run);
    expect(code).toBe(0);
    expect(setup.createAdministrator).toHaveBeenCalledWith({
      email: DETAILS.email,
      name: "ada",
      password: null,
      shareUsageData: true,
    });
    expect(setup.issueLink).toHaveBeenCalledWith("user-1");
    // The link alone, on standard output, as the command's result.
    expect(stdout).toEqual([
      "/admin/reset-password?for=first-admin&token=tok-1",
    ]);
    expect(everythingPrinted(ctx)).toContain("with no password yet");
    expect(everythingPrinted(ctx)).toContain("2026-12-08T13:00:00.000Z");
  });

  it("names the account after its email when no name is given and nobody can be asked", async () => {
    const setup = recordingSetup();
    const run = io({
      env: { [ADMIN_PASSWORD_ENV]: STRONG },
      connect: vi.fn(async () => ({ setup, close: async () => undefined })),
    });
    expect(
      await runCreateAdmin({ email: "sara.k@example.com" }, context(), run)
    ).toBe(0);
    expect(setup.createAdministrator).toHaveBeenCalledWith({
      email: "sara.k@example.com",
      name: "sara.k",
      password: STRONG,
      shareUsageData: true,
    });
  });

  it("never prints the password, nor mints a link, when one is given", async () => {
    const ctx = context();
    const setup = recordingSetup();
    const run = io({
      env: { [ADMIN_PASSWORD_ENV]: STRONG },
      connect: vi.fn(async () => ({ setup, close: async () => undefined })),
    });
    expect(await runCreateAdmin({ email: DETAILS.email }, ctx, run)).toBe(0);
    expect(everythingPrinted(ctx)).toContain(DETAILS.email);
    expect(everythingPrinted(ctx)).not.toContain(STRONG);
    expect(setup.issueLink).not.toHaveBeenCalled();
    expect(stdout).toEqual([]);
  });

  it("prints a new link, voiding the lost one, for the administrator still without a password", async () => {
    const ctx = context();
    const setup = recordingSetup({
      administratorExists: vi.fn(async () => true),
    });
    const run = io({
      connect: vi.fn(async () => ({ setup, close: async () => undefined })),
    });
    expect(await runCreateAdmin({ email: DETAILS.email }, ctx, run)).toBe(0);
    expect(setup.createAdministrator).not.toHaveBeenCalled();
    expect(setup.pendingFirstAdmin).toHaveBeenCalledWith(DETAILS.email);
    expect(setup.issueLink).toHaveBeenCalledWith("user-1");
    expect(everythingPrinted(ctx)).toContain("no longer works");
    expect(stdout).toHaveLength(1);
  });

  it("reports setup as complete, printing no link, for any other account once an administrator exists", async () => {
    const setup = recordingSetup({
      administratorExists: vi.fn(async () => true),
      pendingFirstAdmin: vi.fn(async () => null),
    });
    const run = io({
      connect: vi.fn(async () => ({ setup, close: async () => undefined })),
    });
    expect(await runCreateAdmin({ email: DETAILS.email }, context(), run)).toBe(
      1
    );
    expect(stderr.join("\n")).toContain("(SETUP_ALREADY_COMPLETE)");
    expect(setup.issueLink).not.toHaveBeenCalled();
    expect(stdout).toEqual([]);
  });

  it("with a password given, never asks for a link once an administrator exists", async () => {
    const setup = recordingSetup({
      administratorExists: vi.fn(async () => true),
    });
    const run = io({
      env: { [ADMIN_PASSWORD_ENV]: STRONG },
      connect: vi.fn(async () => ({ setup, close: async () => undefined })),
    });
    expect(await runCreateAdmin({ email: DETAILS.email }, context(), run)).toBe(
      1
    );
    expect(setup.pendingFirstAdmin).not.toHaveBeenCalled();
    expect(setup.issueLink).not.toHaveBeenCalled();
  });

  it("under --dry-run without a password, names the link it would print and mints none", async () => {
    const ctx = context();
    const setup = recordingSetup();
    const run = io({
      connect: vi.fn(async () => ({ setup, close: async () => undefined })),
    });
    expect(
      await runCreateAdmin({ email: DETAILS.email, dryRun: true }, ctx, run)
    ).toBe(0);
    expect(everythingPrinted(ctx)).toContain("one-time sign-in link");
    expect(setup.createAdministrator).not.toHaveBeenCalled();
    expect(setup.issueLink).not.toHaveBeenCalled();
    expect(stdout).toEqual([]);
  });

  it("under --dry-run, names the new link a real run would print for the administrator still without a password", async () => {
    // The real run prints a new link here, voiding the lost one; the preview must say the same.
    const ctx = context();
    const setup = recordingSetup({
      administratorExists: vi.fn(async () => true),
    });
    const run = io({
      connect: vi.fn(async () => ({ setup, close: async () => undefined })),
    });
    expect(
      await runCreateAdmin({ email: DETAILS.email, dryRun: true }, ctx, run)
    ).toBe(0);
    const printed = everythingPrinted(ctx);
    expect(printed).toContain("a new one-time sign-in link");
    expect(printed).toContain("voiding the one printed before");
    expect(printed).not.toContain("A real run would refuse");
    expect(setup.pendingFirstAdmin).toHaveBeenCalledWith(DETAILS.email);
    expect(setup.issueLink).not.toHaveBeenCalled();
    expect(stdout).toEqual([]);
  });

  it("under --dry-run, names setup as complete for any other account once an administrator exists", async () => {
    const ctx = context();
    const setup = recordingSetup({
      administratorExists: vi.fn(async () => true),
      pendingFirstAdmin: vi.fn(async () => null),
    });
    const run = io({
      connect: vi.fn(async () => ({ setup, close: async () => undefined })),
    });
    expect(
      await runCreateAdmin({ email: DETAILS.email, dryRun: true }, ctx, run)
    ).toBe(0);
    expect(everythingPrinted(ctx)).toContain("A real run would refuse");
    expect(everythingPrinted(ctx)).toContain("Setup is already complete");
  });

  it.each([
    [true, USAGE_ON],
    [false, USAGE_OFF],
  ])(
    "stores the usage-data switch where it starts (on: %s) and says so in one line after the account's",
    async (startsOn, line) => {
      const ctx = context();
      const setup = recordingSetup();
      const run = io({
        env: { [ADMIN_PASSWORD_ENV]: STRONG },
        usageDataStart: vi.fn(async () => startsOn),
        connect: vi.fn(async () => ({ setup, close: async () => undefined })),
      });
      expect(await runCreateAdmin({ email: DETAILS.email }, ctx, run)).toBe(0);
      expect(setup.storeUsageData).toHaveBeenCalledWith(startsOn);
      expect(ctx.logger.success).toHaveBeenCalledWith(
        `Created the first administrator. Sign in as ${DETAILS.email}.`
      );
      // One usage-data line, and it is the one for where the switch was stored.
      const usageLines = everythingPrinted(ctx)
        .split("\n")
        .filter(printed => printed.startsWith("Usage data is"));
      expect(usageLines).toEqual([line]);
      expect(ctx.logger.info).toHaveBeenCalledWith(line);
    }
  );

  it("without a password, says where usage data stands after the account's line and before the link's", async () => {
    const ctx = context();
    const setup = recordingSetup();
    const run = io({
      usageDataStart: vi.fn(async () => false),
      connect: vi.fn(async () => ({ setup, close: async () => undefined })),
    });
    expect(await runCreateAdmin({ email: DETAILS.email }, ctx, run)).toBe(0);
    expect(setup.storeUsageData).toHaveBeenCalledWith(false);
    const info = (ctx.logger.info as ReturnType<typeof vi.fn>).mock.calls.map(
      call => String(call[0])
    );
    expect(info[0]).toBe(USAGE_OFF);
    // No address is configured here, so the link is a path to open on the site.
    expect(info[1]).toMatch(
      /^Start the site, then open this path on the address the site is served on/
    );
    expect(info).toHaveLength(2);
  });

  it("a new link for an earlier run's administrator stores no switch and says nothing of usage data", async () => {
    const ctx = context();
    const setup = recordingSetup({
      administratorExists: vi.fn(async () => true),
    });
    const run = io({
      connect: vi.fn(async () => ({ setup, close: async () => undefined })),
    });
    expect(await runCreateAdmin({ email: DETAILS.email }, ctx, run)).toBe(0);
    expect(setup.issueLink).toHaveBeenCalled();
    expect(setup.storeUsageData).not.toHaveBeenCalled();
    expect(everythingPrinted(ctx)).not.toContain("Usage data is");
  });

  it("under --dry-run, names the usage-data switch it would store and stores none", async () => {
    const ctx = context();
    const setup = recordingSetup();
    const run = io({
      env: { [ADMIN_PASSWORD_ENV]: STRONG },
      usageDataStart: vi.fn(async () => false),
      connect: vi.fn(async () => ({ setup, close: async () => undefined })),
    });
    expect(
      await runCreateAdmin({ email: DETAILS.email, dryRun: true }, ctx, run)
    ).toBe(0);
    expect(everythingPrinted(ctx)).toContain(
      "the site's usage data switch, off"
    );
    expect(setup.storeUsageData).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    "refuses a live database with 2 before asking or connecting (dry run: %s)",
    async dryRun => {
      const ctx = context();
      const run = io({
        env: { [ADMIN_PASSWORD_ENV]: STRONG },
        interactive: true,
        database: () => LIVE,
      });
      expect(
        await runCreateAdmin({ email: DETAILS.email, dryRun }, ctx, run)
      ).toBe(2);
      expect(run.connect).not.toHaveBeenCalled();
      expect(run.ask).not.toHaveBeenCalled();
      const printed = stderr.join("\n");
      expect(printed).toContain("(ADMIN_LIVE_DATABASE)");
      // The database as the run's first line names it, and where the first administrator is made.
      expect(printed).toContain("db.example.invalid:5432/x · PostgreSQL");
      expect(printed).toContain("/admin/setup");
      expect(printed).toContain("nextly setup-token");
    }
  );

  // The command and the local owner rule judge "on this machine" by one rule: a SQLite path the
  // run's line cannot read plainly is still a file here.
  it.each([
    "file:./data/nextly.db?mode=rwc",
    "file:./data/first@admin.db",
    "file:./data/nextly.db",
  ])(
    "treats the SQLite file %s as on this machine, as the local owner rule does",
    async url => {
      const database = databaseTarget({
        url,
        dialect: "sqlite",
        env: {},
        folder: "/app",
      });
      expect(heldOnThisMachine(database, url)).toBe(true);
      const run = io({
        env: { [ADMIN_PASSWORD_ENV]: STRONG },
        database: () => database,
        databaseUrl: url,
      });
      expect(
        await runCreateAdmin({ email: DETAILS.email }, context(), run)
      ).toBe(0);
      expect(run.connect).toHaveBeenCalled();
    }
  );

  it.each(["libsql://site.example.turso.io", "https://db.example.test/site"])(
    "refuses the network SQLite %s, as the local owner rule does not hold it",
    async url => {
      const database = databaseTarget({
        url,
        dialect: "sqlite",
        env: {},
        folder: "/app",
      });
      expect(heldOnThisMachine(database, url)).toBe(false);
      const run = io({
        env: { [ADMIN_PASSWORD_ENV]: STRONG },
        database: () => database,
        databaseUrl: url,
      });
      expect(
        await runCreateAdmin({ email: DETAILS.email }, context(), run)
      ).toBe(2);
      expect(stderr.join("\n")).toContain("(ADMIN_LIVE_DATABASE)");
      expect(run.connect).not.toHaveBeenCalled();
    }
  );

  it("leaves a database nobody named to the connection's own error", async () => {
    const run = io({
      env: { [ADMIN_PASSWORD_ENV]: STRONG },
      database: () => ({ ...LIVE, kind: "none", target: "none" }),
    });
    expect(await runCreateAdmin({ email: DETAILS.email }, context(), run)).toBe(
      0
    );
    expect(run.connect).toHaveBeenCalled();
  });

  it.each([undefined, "editor", "super-admin"])(
    "refuses --role %s with 2, connecting to nothing, where the spelling takes a role",
    async role => {
      const run = io({ env: { [ADMIN_PASSWORD_ENV]: STRONG } });
      expect(
        await runCreateAdmin({ email: DETAILS.email, role }, context(), run, {
          takesRole: true,
        })
      ).toBe(2);
      expect(stderr.join("\n")).toContain("(USER_ROLE_UNSUPPORTED)");
      expect(run.connect).not.toHaveBeenCalled();
    }
  );

  it("takes --role admin", async () => {
    const run = io({ env: { [ADMIN_PASSWORD_ENV]: STRONG } });
    expect(
      await runCreateAdmin(
        { email: DETAILS.email, role: "admin" },
        context(),
        run,
        { takesRole: true }
      )
    ).toBe(0);
  });

  it("refuses an email that is not one", async () => {
    const ctx = context();
    const run = io({ env: { [ADMIN_PASSWORD_ENV]: STRONG } });
    expect(
      await runCreateAdmin({ email: "not-an-email", name: "Ada" }, ctx, run)
    ).toBe(1);
    expect(stderr.join("\n")).toContain("(ADMIN_EMAIL_INVALID)");
    expect(run.connect).not.toHaveBeenCalled();
  });

  it("under --dry-run, names a detail that cannot be had as the refusal, exits 0, and connects to nothing", async () => {
    const ctx = context();
    const run = io({ env: { [ADMIN_PASSWORD_ENV]: STRONG } });
    expect(
      await runCreateAdmin(
        { email: "not-an-email", name: "Ada", dryRun: true },
        ctx,
        run
      )
    ).toBe(0);
    const info = (ctx.logger.info as ReturnType<typeof vi.fn>).mock.calls.map(
      call => String(call[0])
    );
    expect(
      info.some(line => line.startsWith("A real run would refuse: "))
    ).toBe(true);
    expect(info.at(-1)).toBe("Dry run: nothing was changed.");
    expect(run.connect).not.toHaveBeenCalled();
  });

  it("reports setup as complete, with a failing code, when an administrator exists", async () => {
    const ctx = context();
    const setup = recordingSetup({
      administratorExists: vi.fn(async () => true),
    });
    const run = io({
      env: { [ADMIN_PASSWORD_ENV]: STRONG },
      connect: vi.fn(async () => ({ setup, close: async () => undefined })),
    });
    expect(
      await runCreateAdmin(
        { email: DETAILS.email, name: DETAILS.name },
        ctx,
        run
      )
    ).toBe(1);
    expect(stderr.join("\n")).toContain("Setup is already complete");
    expect(stderr.join("\n")).toContain("(SETUP_ALREADY_COMPLETE)");
  });
});

describe("the registered command", () => {
  function program(): Command {
    const root = new Command().exitOverride();
    registerCreateAdminCommand(root, () => context());
    return root;
  }

  it("takes no password argument", () => {
    const command = program().commands.find(
      c => c.name() === CREATE_ADMIN_COMMAND
    );
    expect(command?.options.map(option => option.long)).toEqual([
      "--dry-run",
      "--email",
      "--name",
    ]);
  });

  it("refuses --password as an unknown option", async () => {
    const root = program();
    root.commands.forEach(c =>
      c.exitOverride().configureOutput({ writeErr: () => undefined })
    );
    await expect(
      root.parseAsync(
        ["node", "nextly", CREATE_ADMIN_COMMAND, "--password", STRONG],
        { from: "node" }
      )
    ).rejects.toThrow(/unknown option/);
  });
});
