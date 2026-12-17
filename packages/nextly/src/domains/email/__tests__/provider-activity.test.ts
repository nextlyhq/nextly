/**
 * What a provider mutation writes to the activity log, and what it must not.
 *
 * The trail exists because an actor who can edit a provider can point every
 * password-reset and verification email at a relay they control. It is read by
 * more people than the record it describes, so the value of the trail depends
 * entirely on it never carrying what it audits.
 */

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

import { container } from "../../../di/container";
import { getCoreSchema } from "../../../schemas";
import type { LogActivityInput } from "../../../services/dashboard/activity-log-service";
import type { Logger } from "../../../services/shared";
import { SYSTEM_ACTOR } from "../../../auth/request-actor";
import { SYSTEM_CONTEXT } from "../../../shared/types";
import { forgetRecordedSystemWrites } from "../../audit/system-run";
import { createTableBody } from "../../schema/pipeline/sql-templates/create-table-body";
import { EMAIL_PROVIDER_ACTIVITY_COLLECTION } from "../provider-activity";
import { defineEmailProvider } from "../provider-definition";
import { getEmailProviderRegistry } from "../services/email-provider-registry";
import { EmailProviderService } from "../services/email-provider-service";

vi.mock("../../../lib/env", () => ({
  env: {
    NEXTLY_SECRET: "test-secret-that-is-long-enough-for-derivation",
    DB_DIALECT: "sqlite",
    DATABASE_URL: undefined,
    NODE_ENV: "test",
  },
}));

const PASSWORD = "the-smtp-password-nobody-should-see";
const ACTOR = { type: "user" as const, id: "user-1" };

const logger: Logger = {
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
};

/** Captures what the service hands the activity log. */
const logged: LogActivityInput[] = [];

function makeAdapter(db: ReturnType<typeof drizzle>): DrizzleAdapter {
  return {
    dialect: "sqlite" as const,
    getDrizzle: () => db,
    getCapabilities: () => ({ dialect: "sqlite" as const }),
    connect: async () => {},
    disconnect: async () => {},
    executeQuery: async () => [],
    transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(db),
  } as unknown as DrizzleAdapter;
}

/** Rendered from the shipped core schema, never hand-copied DDL. */
function createEmailProvidersTable(sqlite: Database.Database): void {
  const { tables } = getCoreSchema("sqlite");
  const spec = tables.find(table => table.name === "email_providers");
  if (!spec) {
    expect.fail(
      "email_providers is absent from the core schema — this fixture can no longer be derived from it."
    );
  }
  sqlite.exec(
    `CREATE TABLE "email_providers" (\n${createTableBody(spec, (id: string) => `"${id}"`)}\n)`
  );
}

const INPUT = {
  name: "Production SMTP",
  type: "smtp" as const,
  fromEmail: "noreply@example.com",
  fromName: "App",
  configuration: {
    host: "smtp.example.com",
    port: 587,
    secure: true,
    auth: { user: "postmaster", pass: PASSWORD },
  },
  isDefault: false,
  isActive: true,
};

describe("email provider activity", () => {
  let sqlite: Database.Database;
  let service: EmailProviderService;

  beforeEach(() => {
    // A provider that accepts anything, including nothing. Registered so a
    // type change can legitimately land with no configuration of its own.
    getEmailProviderRegistry().register(
      defineEmailProvider({
        type: "permissive",
        label: "Permissive",
        configFields: [],
        parseConfig: input => (input ?? {}) as Record<string, unknown>,
        createAdapter: () => ({
          send: () => Promise.resolve({ success: true, messageId: "x" }),
        }),
      })
    );

    // A parser that rebuilds its output field by field, reversing the
    // insertion order on the way back out. Ordinary to write, and the write
    // path treats the two orders as the same configuration.
    getEmailProviderRegistry().register(
      defineEmailProvider({
        type: "reordering",
        label: "Reordering",
        configFields: [],
        parseConfig: input =>
          Object.fromEntries(
            Object.entries((input ?? {}) as Record<string, unknown>).reverse()
          ) as Record<string, unknown>,
        createAdapter: () => ({
          send: () => Promise.resolve({ success: true, messageId: "x" }),
        }),
      })
    );

    sqlite = new Database(":memory:");
    createEmailProvidersTable(sqlite);
    service = new EmailProviderService(
      makeAdapter(drizzle({ client: sqlite })),
      logger
    );

    logged.length = 0;
    // `register` takes a FACTORY, so the fake is returned rather than stored.
    // A new start's places, so the site's own change is recorded afresh.
    forgetRecordedSystemWrites();
    // Both writes: the one a person's change goes through, and the one that
    // must land, which the site's own change goes through.
    container.register("activityLogService", () => ({
      logActivity: (input: LogActivityInput) => {
        logged.push(input);
        return Promise.resolve();
      },
      logActivityOrThrow: (input: LogActivityInput) => {
        logged.push(input);
        return Promise.resolve();
      },
    }));
  });

  afterEach(() => {
    getEmailProviderRegistry().reset();
    sqlite.close();
    // No per-key removal on the container; this file registers nothing else.
    container.clear();
    vi.clearAllMocks();
  });

  it("records a create against the acting user", async () => {
    const provider = await service.createProvider(INPUT, ACTOR);

    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatchObject({
      userId: "user-1",
      action: "create",
      collection: EMAIL_PROVIDER_ACTIVITY_COLLECTION,
      entryId: provider.id,
      entryTitle: "Production SMTP",
      metadata: { providerType: "smtp" },
    });
  });

  it("never writes any part of the configuration", async () => {
    // All four actions, in an order the product allows: a default provider
    // cannot be deleted, so the promoted one is not the one removed.
    const created = await service.createProvider(INPUT, ACTOR);
    await service.updateProvider(
      created.id,
      {
        configuration: {
          ...INPUT.configuration,
          auth: { user: "postmaster", pass: "a-new-password" },
        },
      },
      ACTOR
    );
    await service.deleteProvider(created.id, ACTOR);

    const promoted = await service.createProvider(
      { ...INPUT, name: "Secondary SMTP" },
      ACTOR
    );
    await service.setDefault(promoted.id, ACTOR);

    // The whole point. Asserted over the SERIALISED rows, because a credential
    // nested three levels down inside `metadata` would satisfy any field-by-
    // field check written from the shape this code happens to produce today.
    const serialised = JSON.stringify(logged);
    expect(serialised).not.toContain(PASSWORD);
    expect(serialised).not.toContain("a-new-password");
    expect(serialised).not.toContain("postmaster");
    expect(serialised).not.toContain("smtp.example.com");
  });

  it("names which fields an update touched, and only those", async () => {
    const created = await service.createProvider(INPUT, ACTOR);
    logged.length = 0;

    await service.updateProvider(created.id, { name: "Renamed" }, ACTOR);

    expect(logged[0]?.metadata).toEqual({
      providerType: "smtp",
      changedFields: ["name"],
    });
  });

  it("counts a configuration change as one name, not by inner path", async () => {
    const created = await service.createProvider(INPUT, ACTOR);
    logged.length = 0;

    await service.updateProvider(
      created.id,
      {
        configuration: {
          ...INPUT.configuration,
          auth: { user: "postmaster", pass: "rotated" },
        },
      },
      ACTOR
    );

    // `auth.pass` would say WHICH credential changed, which is a detail about
    // the secret in a row the secret is not supposed to reach.
    expect(logged[0]?.metadata).toEqual({
      providerType: "smtp",
      changedFields: ["configuration"],
    });
  });

  it("does not report a credential change when the credential did not change", async () => {
    // The form always sends `configuration`, even when only the name was
    // edited. Encryption is randomised — a fresh salt and IV per call — so
    // comparing the new ciphertext with the stored one made every save look
    // like a credential change. A false alarm on the one signal the trail
    // exists for is worse than no entry.
    const created = await service.createProvider(INPUT, ACTOR);
    logged.length = 0;

    await service.updateProvider(
      created.id,
      { name: "Renamed", configuration: INPUT.configuration },
      ACTOR
    );

    expect(logged[0]?.metadata).toEqual({
      providerType: "smtp",
      changedFields: ["name"],
    });
  });

  // The write path treats two field orders as the same configuration, so the
  // audit trail has to agree. Deciding this by comparing serialised text
  // reports a change whenever a parser rebuilds its output field by field —
  // a false alarm on the one signal the trail exists for, raised by a save
  // that altered nothing.
  it("does not report a change when only the field order moved", async () => {
    const created = await service.createProvider(
      {
        ...INPUT,
        type: "reordering" as never,
        configuration: { host: "smtp.example.com", user: "postmaster" },
      },
      ACTOR
    );
    logged.length = 0;

    await service.updateProvider(
      created.id,
      {
        name: "Renamed",
        configuration: { user: "postmaster", host: "smtp.example.com" },
      },
      ACTOR
    );

    expect(logged[0]?.metadata).toEqual({
      providerType: "reordering",
      changedFields: ["name"],
    });
  });

  it("does report one when the credential actually changes", async () => {
    // The control: exempting an identical configuration must not exempt a
    // real rotation, which is the event the trail is for.
    const created = await service.createProvider(INPUT, ACTOR);
    logged.length = 0;

    await service.updateProvider(
      created.id,
      {
        configuration: {
          ...INPUT.configuration,
          auth: { user: "postmaster", pass: "rotated" },
        },
      },
      ACTOR
    );

    expect(logged[0]?.metadata).toEqual({
      providerType: "smtp",
      changedFields: ["configuration"],
    });
  });

  it("records nothing for a request key the service does not recognise", async () => {
    // The update body is a cast over parsed JSON. An unknown key is ignored by
    // every write, so reporting it would claim a change that never happened —
    // and put a request-controlled string into a widely readable row.
    const created = await service.createProvider(INPUT, ACTOR);
    logged.length = 0;

    await service.updateProvider(
      created.id,
      { notAProviderField: true } as unknown as Parameters<
        typeof service.updateProvider
      >[1],
      ACTOR
    );

    // No entry at all. `data` is a cast over parsed JSON, so an unknown key is
    // ignored by every write — and an entry the feed renders as "updated
    // Production SMTP" for a request that wrote nothing is a claim that
    // something happened.
    expect(logged).toHaveLength(0);
  });

  it("records nothing when an update changes nothing", async () => {
    const created = await service.createProvider(INPUT, ACTOR);
    logged.length = 0;

    await service.updateProvider(created.id, { name: INPUT.name }, ACTOR);

    // Not a fieldless entry — no entry. The form submits every field whether
    // or not the operator touched one, so a save that moved nothing is the
    // ordinary case, and the feed rendering it as "updated Production SMTP"
    // would make most entries in the trail claims about nothing.
    expect(logged).toHaveLength(0);
  });

  it("records a promotion to default", async () => {
    const created = await service.createProvider(INPUT, ACTOR);
    logged.length = 0;

    await service.setDefault(created.id, ACTOR);

    expect(logged[0]).toMatchObject({
      action: "update",
      entryId: created.id,
      metadata: { providerType: "smtp", changedFields: ["isDefault"] },
    });
  });

  it("records a delete, naming the provider that no longer exists", async () => {
    const created = await service.createProvider(INPUT, ACTOR);
    logged.length = 0;

    await service.deleteProvider(created.id, ACTOR);

    // The feed outlives the row, so the heading has to be carried at write
    // time — after the delete there is nothing left to resolve it from.
    expect(logged[0]).toMatchObject({
      action: "delete",
      entryId: created.id,
      entryTitle: "Production SMTP",
    });
  });

  it("reports the configuration a type change silently discarded", async () => {
    // A type change with no configuration REPLACES the stored one with an
    // empty object. The diff only ran when the caller sent a configuration, so
    // the entry said "type" and nothing else — a record that reads as harmless
    // over a change that discarded the credentials.
    const created = await service.createProvider(INPUT, ACTOR);
    logged.length = 0;

    // The target must ACCEPT an empty configuration, or the update is refused
    // before it can discard anything and the test passes on the wrong path.
    // Resend requires an api key, so a permissive fixture is the only shape
    // that reaches the branch this is about.
    await service.updateProvider(created.id, { type: "permissive" }, ACTOR);

    expect(logged[0]?.metadata).toEqual({
      providerType: "permissive",
      changedFields: ["type", "configuration"],
    });
  });

  it("does not claim a promotion changed anything when it did not", async () => {
    // A client retry promotes a provider that is already the default. The
    // final state is identical, and the update path beside this one already
    // reports nothing for a value that did not move.
    const created = await service.createProvider(
      { ...INPUT, isDefault: true },
      ACTOR
    );
    logged.length = 0;

    await service.setDefault(created.id, ACTOR);

    // A client retry on a provider that is already the default writes nothing,
    // by the same rule the update path follows — decided in one place so the
    // two cannot come to disagree.
    expect(logged).toHaveLength(0);
  });

  it("records a promotion that did change something", async () => {
    // The control: the guard must not silence a real promotion.
    const created = await service.createProvider(INPUT, ACTOR);
    logged.length = 0;

    await service.setDefault(created.id, ACTOR);

    expect(logged[0]?.metadata).toMatchObject({
      changedFields: ["isDefault"],
    });
  });

  it("records one deletion when two deletes race", async () => {
    // Both callers read the row before either statement runs. The second
    // affects nothing, and attributing a deletion to whoever sent it would be
    // an event that never happened.
    const created = await service.createProvider(INPUT, ACTOR);
    logged.length = 0;

    await Promise.all([
      service.deleteProvider(created.id, ACTOR),
      service.deleteProvider(created.id, ACTOR),
    ]);

    expect(logged.filter(entry => entry.action === "delete")).toHaveLength(1);
  });

  /**
   * Delete the row the moment the mutation has read it.
   *
   * Deleting it beforehand would not reach the mechanism at all: both methods
   * start by reading the provider and would fail there, leaving the guard
   * after the write untested. The window that matters is between that read and
   * the statement, so the fixture opens it on the read itself.
   */
  function deleteAfterTheMutationReadsIt(id: string): void {
    const target = service as unknown as {
      getRawProvider: (id: string) => Promise<unknown>;
    };
    const original = target.getRawProvider.bind(target);
    target.getRawProvider = async (wanted: string) => {
      const row = await original(wanted);
      sqlite.prepare("delete from email_providers where id = ?").run(id);
      return row;
    };
  }

  it("records no update when a delete wins the race", async () => {
    // The delete lands after the read, so the update matches nothing. An entry
    // naming the fields it meant to change would describe a row that no longer
    // exists — an audit event for a change the database never made.
    const created = await service.createProvider(INPUT, ACTOR);
    deleteAfterTheMutationReadsIt(created.id);
    logged.length = 0;

    await expect(
      service.updateProvider(created.id, { name: "Renamed" }, ACTOR)
    ).rejects.toMatchObject({ code: "NOT_FOUND" });

    expect(logged).toHaveLength(0);
  });

  it("records no promotion when a delete wins the race", async () => {
    // Same race against `setDefault`. Promotion decides which provider sends
    // every unrouted message, so a promotion recorded for a provider that was
    // never promoted is the most misleading entry this trail can hold.
    const created = await service.createProvider(INPUT, ACTOR);
    deleteAfterTheMutationReadsIt(created.id);
    logged.length = 0;

    await expect(service.setDefault(created.id, ACTOR)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });

    expect(logged).toHaveLength(0);
  });

  it("records every actor that can name itself, as what it is", async () => {
    // A seed, a migration or an API key carries no account, and each used to
    // record NOTHING: the row's only identity column was read as a user
    // reference, so an id with no account behind it filed as an already-erased
    // identity. The kind is on the row now, so each is recorded as itself and a
    // credential change stops being invisible.
    //
    // An ABSENT actor is still not recorded, and it is not the same thing as a
    // system one. This seam takes the actor its caller passes and does not
    // default it, so `undefined` here means the caller named nobody — there is
    // no identity to attribute the write to. `SYSTEM_ACTOR`, which
    // `actorForWrite(null, null)` returns on the paths that DO default, is an
    // identity and is recorded; see the case below.
    await service.createProvider(INPUT);
    expect(logged).toHaveLength(0);
    await service.createProvider(
      { ...INPUT, name: "By key" },
      {
        type: "apiKey",
        id: "key-1",
      }
    );
    await service.createProvider(
      { ...INPUT, name: "By system" },
      {
        type: "user",
        id: SYSTEM_CONTEXT.user?.id ?? "system",
      }
    );

    // The key's row, and the site's own change as the site's, never as a
    // person.
    expect(logged).toHaveLength(2);
    expect(logged[0]).toMatchObject({ actorType: "apiKey", userId: "key-1" });
    expect(logged[1]).toMatchObject({
      actorType: "system",
      userId: "system",
      action: "run",
    });
  });

  it("records a system actor's changes, in either shape it arrives in, as one System row per place per start", async () => {
    // `actorForWrite(null, null)` returns `SYSTEM_ACTOR` for every write that
    // names no actor — imports, jobs, migrations, and any internal call that
    // simply did not pass one. Requiring an id would drop exactly those.
    //
    // Both spellings, because they arrive by different routes: the canonical
    // actor carries no id at all, and a seed passing SYSTEM_CONTEXT arrives as
    // a USER actor holding the reserved id. Filing the second as a person would
    // attribute an internal write to an account nobody owns.
    await service.createProvider({ ...INPUT, name: "By a job" }, SYSTEM_ACTOR);
    await service.createProvider(
      { ...INPUT, name: "By a seed" },
      { type: "user", id: SYSTEM_CONTEXT.user?.id ?? "system" }
    );

    // Both are the site's own change from one place: one System row, and
    // never a person's.
    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatchObject({
      actorType: "system",
      userId: "system",
      action: "run",
      collection: "system-runs",
      entryId: `settings:${EMAIL_PROVIDER_ACTIVITY_COLLECTION}:created`,
      metadata: expect.objectContaining({ run: "system-write" }),
    });
  });

  it("does not fail the mutation when the trail cannot be written", async () => {
    container.register("activityLogService", () => ({
      logActivity: () => Promise.reject(new Error("activity log is down")),
    }));

    // The write has already committed. Turning a completed credential change
    // into a reported failure would leave the caller believing the opposite of
    // the truth.
    await expect(service.createProvider(INPUT, ACTOR)).resolves.toMatchObject({
      name: "Production SMTP",
    });
    // Not silent, though: a trail that stops being written shows up in the log.
    expect(logger.error).toHaveBeenCalledWith(
      "Failed to record email provider activity",
      expect.objectContaining({ action: "create" })
    );
  });

  describe("a logger that throws while reporting a failed trail write", () => {
    it("does not turn a committed mutation into a failure", async () => {
      // The mutation has already committed by the time the trail is written, so
      // an installed logger that throws while reporting the trail's own failure
      // must not escape: reporting a create as failed after it happened invites
      // a retry of something that does not need one.
      const sqlite = new Database(":memory:");
      createEmailProvidersTable(sqlite);
      const throwing: Logger = {
        ...logger,
        error: () => {
          throw new Error("the logging transport is down");
        },
      };
      const service = new EmailProviderService(
        makeAdapter(drizzle({ client: sqlite })),
        throwing
      );

      // The trail write has to genuinely FAIL. An absent registration is not
      // enough: `recordProviderActivity` treats that as a boot-time fact and
      // returns without writing, so the recovery path is never entered and this
      // test would pass without reaching what it names.
      container.register("activityLogService", () => ({
        logActivity: () => Promise.reject(new Error("activity store is down")),
      }));

      await expect(
        service.createProvider({ ...INPUT, name: "Committed" }, ACTOR)
      ).resolves.toMatchObject({ name: "Committed" });

      sqlite.close();
    });
  });

  describe("the provider a promotion displaces", () => {
    it("is recorded alongside the one promoted", async () => {
      // A promotion changes two rows. Recording only the winner leaves a trail
      // that says what took over and never what it took over from — and after a
      // second promotion nothing distinguishes the provider that held the
      // default from one that never did.
      const first = await service.createProvider(
        { ...INPUT, name: "First", isDefault: true },
        ACTOR
      );
      const second = await service.createProvider(
        { ...INPUT, name: "Second" },
        ACTOR
      );
      logged.length = 0;

      await service.setDefault(second.id, ACTOR);

      const entries = logged.filter(entry => entry.action === "update");
      expect(entries.map(entry => entry.entryId)).toEqual([
        first.id,
        second.id,
      ]);
      for (const entry of entries) {
        expect(entry.metadata).toMatchObject({ changedFields: ["isDefault"] });
      }
    });

    it("records nothing extra when the promoted provider was already default", async () => {
      // The control. A client retry demotes and re-promotes the same row, whose
      // final state is the state it started in — recording a displacement for it
      // would manufacture an event out of a no-op, which is the property the
      // promotion entry already has.
      const only = await service.createProvider(
        { ...INPUT, name: "Only", isDefault: true },
        ACTOR
      );
      logged.length = 0;

      await service.setDefault(only.id, ACTOR);

      expect(logged).toHaveLength(0);
    });

    it("is recorded when a create takes the default", async () => {
      // The demoting statement is the same one `setDefault` runs, reached by a
      // different method. The trail has to name the row that lost the default
      // however the promotion arrived.
      const first = await service.createProvider(
        { ...INPUT, name: "First", isDefault: true },
        ACTOR
      );
      logged.length = 0;

      const second = await service.createProvider(
        { ...INPUT, name: "Second", isDefault: true },
        ACTOR
      );

      // The create is named first because the insert lands first: the
      // demotion follows it inside the same transaction, so the table passes
      // from one default to one default rather than through none.
      expect(logged.map(entry => [entry.action, entry.entryId])).toEqual([
        ["create", second.id],
        ["update", first.id],
      ]);
    });

    it("is recorded when an update takes the default", async () => {
      const first = await service.createProvider(
        { ...INPUT, name: "First", isDefault: true },
        ACTOR
      );
      const second = await service.createProvider(
        { ...INPUT, name: "Second" },
        ACTOR
      );
      logged.length = 0;

      await service.updateProvider(second.id, { isDefault: true }, ACTOR);

      expect(logged.map(entry => [entry.action, entry.entryId])).toEqual([
        ["update", first.id],
        ["update", second.id],
      ]);
    });

    /**
     * Create a provider whose plugin is then removed.
     *
     * A BUILT-IN type cannot stand in for this: `reset()` re-seeds the built-ins,
     * so a provider stored as `smtp` is still registered afterwards and the
     * fixture never reaches the guard it was written for.
     */
    async function orphanedProvider(name: string, isDefault = false) {
      getEmailProviderRegistry().register(
        defineEmailProvider({
          type: "temporary-plugin",
          label: "Temporary",
          parseConfig: (input: unknown) => input as Record<string, unknown>,
          createAdapter: () => ({
            send: () => Promise.resolve({ success: true, messageId: "x" }),
          }),
          configFields: [],
        })
      );
      const created = await service.createProvider(
        {
          ...INPUT,
          name,
          type: "temporary-plugin" as typeof INPUT.type,
          configuration: {},
          isDefault,
        },
        ACTOR
      );
      // The plugin goes away; the row stays.
      getEmailProviderRegistry().reset();
      return created;
    }

    it("refuses a promotion through updateProvider for an orphaned type", async () => {
      // The sibling promotion path. A catch-all PATCH or a Direct API update
      // naming only `isDefault` reaches the same statement `setDefault` does,
      // without ever looking the type up.
      const created = await orphanedProvider("Orphan");
      logged.length = 0;

      await expect(
        service.updateProvider(created.id, { isDefault: true }, ACTOR)
      ).rejects.toThrow(/not registered on this server/);
    });

    it("leaves the existing default alone when it refuses one", async () => {
      // The refusal has to happen before the demotion, or a rejected promotion
      // still costs the install its working default.
      const first = await service.createProvider(
        { ...INPUT, name: "First", isDefault: true },
        ACTOR
      );
      const orphan = await orphanedProvider("Orphan");
      logged.length = 0;

      await expect(
        service.updateProvider(orphan.id, { isDefault: true }, ACTOR)
      ).rejects.toThrow(/not registered on this server/);

      // Nothing moved, and nothing was attributed.
      expect(logged).toHaveLength(0);
      const stillDefault = await service.getProvider(first.id);
      expect(stillDefault.isDefault).toBe(true);
    });

    it("still promotes a type that IS registered", async () => {
      // The control that keeps the guard from refusing the ordinary case.
      const created = await service.createProvider(INPUT, ACTOR);

      await expect(
        service.updateProvider(created.id, { isDefault: true }, ACTOR)
      ).resolves.toMatchObject({ isDefault: true });
    });

    it("records only the promotion when nothing was default", async () => {
      const created = await service.createProvider(INPUT, ACTOR);
      logged.length = 0;

      await service.setDefault(created.id, ACTOR);

      expect(logged).toHaveLength(1);
      expect(logged[0]?.entryId).toBe(created.id);
    });
  });
});

describe("an update over a configuration nobody can decrypt", () => {
  let sqlite: Database.Database;
  let service: EmailProviderService;
  let providerId: string;

  beforeEach(async () => {
    // The permissive target, so a type change can land with no configuration
    // of its own and an empty patch can be accepted.
    getEmailProviderRegistry().register(
      defineEmailProvider({
        type: "permissive",
        label: "Permissive",
        configFields: [],
        parseConfig: input => (input ?? {}) as Record<string, unknown>,
        createAdapter: () => ({
          send: () => Promise.resolve({ success: true, messageId: "x" }),
        }),
      })
    );

    sqlite = new Database(":memory:");
    createEmailProvidersTable(sqlite);
    service = new EmailProviderService(
      makeAdapter(drizzle({ client: sqlite })),
      logger
    );
    // A new start's places, so the site's own change is recorded afresh.
    forgetRecordedSystemWrites();
    // Both writes: the one a person's change goes through, and the one that
    // must land, which the site's own change goes through.
    container.register("activityLogService", () => ({
      logActivity: (input: LogActivityInput) => {
        logged.push(input);
        return Promise.resolve();
      },
      logActivityOrThrow: (input: LogActivityInput) => {
        logged.push(input);
        return Promise.resolve();
      },
    }));
    const created = await service.createProvider(INPUT, ACTOR);
    providerId = created.id;

    // What a NEXTLY_SECRET rotation leaves behind: a value that is still a
    // string and no longer decrypts. `decryptConfiguration` answers `{}` for
    // it, which is also what an empty configuration looks like.
    //
    // Written as JSON, because the column is a JSON text column and Drizzle
    // parses it before the service sees it — raw text here throws in the
    // driver and the test never reaches the branch it is about.
    sqlite
      .prepare("update email_providers set configuration = ? where id = ?")
      .run(
        JSON.stringify("not-a-ciphertext-this-will-not-decrypt"),
        providerId
      );
    logged.length = 0;
  });

  afterEach(() => {
    sqlite.close();
    getEmailProviderRegistry().reset();
    container.clear();
    vi.clearAllMocks();
  });

  it("reports the discarded configuration on a type change", async () => {
    // The branch that replaces the stored configuration without the caller
    // sending one. It decides whether to name `configuration` by asking
    // whether the preimage held anything — and an unreadable preimage decrypts
    // to `{}`, which reads as "there was nothing there". The credentials being
    // discarded are exactly the ones nobody could read.
    await service.updateProvider(providerId, { type: "permissive" }, ACTOR);

    expect(logged[0]?.metadata).toMatchObject({
      changedFields: ["type", "configuration"],
    });
  });

  it("names configuration when an unreadable one is merged over", async () => {
    // The other branch. A permissive target accepts an empty patch, so the
    // merged result is `{}` too — identical to the fallback the unreadable
    // preimage produced, and a string comparison of the two reports no change
    // for a save that replaced an unreadable credential.
    await service.updateProvider(
      providerId,
      { type: "permissive", configuration: {} },
      ACTOR
    );

    expect(logged[0]?.metadata).toMatchObject({
      changedFields: ["type", "configuration"],
    });
  });

  it("reports nothing extra when the preimage is READABLE and empty", async () => {
    // The control, and it has to be an EMPTY readable configuration rather
    // than a rename: `{}` is what both cases produce, so this is the one
    // fixture that distinguishes "nothing was there" from "nobody could read
    // what was there". Without it, both assertions above would pass on a
    // service that had started claiming a configuration change on every save
    // — the false-alarm bug an earlier round removed.
    const readable = await service.createProvider(
      { ...INPUT, name: "Readable", type: "permissive", configuration: {} },
      ACTOR
    );
    logged.length = 0;

    await service.updateProvider(readable.id, { configuration: {} }, ACTOR);

    // Nothing moved, so nothing is recorded. That is what separates this from
    // the two cases above it: an unreadable preimage produces an entry naming
    // `configuration`, and a readable empty one produces no entry at all.
    expect(logged).toHaveLength(0);
  });
});
