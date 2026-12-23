/**
 * A person's notification settings when the database can't say whether
 * their table is there: the read fails, so a caller such as the email job
 * retries, rather than read no choices and fall back on the kind's defaults,
 * which would send an email the person turned off.
 */
import { createDatabaseError } from "@nextlyhq/adapter-drizzle/types";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  clearNoticeKindsForTests,
  defineNoticeKind,
  registerNoticeKind,
  registeredNoticeKind,
} from "../notice-kinds";
import { NoticeSettings, type NoticeSettingsDb } from "../notice-settings";

const assigned = defineNoticeKind({
  key: "test.assigned",
  intent: "activity",
  label: "Assigned to you",
  subjectType: "thing",
  data: z.object({ title: z.string() }),
  render: data => ({ title: data.title }),
  channels: { inApp: true, email: true, emailTiming: "ifUnread" },
});

/** A database whose table probe fails once, then answers, with Email off stored. */
function flakyProbe(): {
  db: NoticeSettingsDb;
  probe: ReturnType<typeof vi.fn>;
} {
  const probe = vi
    .fn<() => Promise<boolean>>()
    .mockRejectedValueOnce(new Error("connection reset"))
    .mockResolvedValue(true);
  const db: NoticeSettingsDb = {
    tableExists: probe,
    select: async <T>() =>
      [{ kind: "test.assigned", inApp: true, email: false }] as T[],
    upsert: async <T>() => undefined as T,
    updateCount: async () => 0,
    delete: async () => 0,
  };
  return { db, probe };
}

afterEach(() => clearNoticeKindsForTests());

describe("notification settings when the table probe fails", () => {
  it("fails the read instead of reading the kind's defaults, and reads the stored choice once the probe answers", async () => {
    const { db, probe } = flakyProbe();
    const settings = new NoticeSettings(db);
    // As the service hands kinds over: read back from the registry.
    registerNoticeKind(assigned);
    const kind = registeredNoticeKind("test.assigned")!;
    await expect(settings.emailOn("alice", kind)).rejects.toThrow(
      "connection reset"
    );
    // The next attempt probes again and reads Alice's Email off.
    await expect(settings.emailOn("alice", kind)).resolves.toBe(false);
    expect(probe).toHaveBeenCalledTimes(2);
  });
});

/** A critical alert, emailed by default: on its own, either switch may be off. */
const stopped = defineNoticeKind({
  key: "test.stopped",
  intent: "operational",
  critical: true,
  label: "Stopped",
  subjectType: "thing",
  data: z.object({ title: z.string() }),
  render: data => ({ title: `${data.title} stopped` }),
  channels: { inApp: true, email: true, emailTiming: "immediate" },
});

/** A stored row as the drivers hand it back. */
interface Row {
  kind: string;
  inApp: boolean | null;
  email: boolean | null;
}

/**
 * A person's settings table in memory: rows read back as stored, and every
 * write kept, so a refused change is seen to have written nothing.
 */
function memoryDb(rows: Row[]): { db: NoticeSettingsDb; writes: Row[] } {
  const writes: Row[] = [];
  const db: NoticeSettingsDb = {
    tableExists: async () => true,
    select: async <T>() => rows.map(row => ({ ...row })) as T[],
    upsert: async <T>(
      _table: string,
      data: Record<string, unknown>,
      options: { updateColumns?: string[] }
    ) => {
      const written = data as unknown as Row;
      writes.push({
        kind: written.kind,
        inApp: written.inApp,
        email: written.email,
      });
      const existing = rows.find(row => row.kind === written.kind);
      if (existing === undefined) {
        rows.push({
          kind: written.kind,
          inApp: written.inApp,
          email: written.email,
        });
      } else {
        for (const column of options.updateColumns ?? []) {
          if (column === "inApp") existing.inApp = written.inApp;
          if (column === "email") existing.email = written.email;
        }
      }
      return undefined as T;
    },
    updateCount: async () => 0,
    delete: async () => 0,
  };
  return { db, writes };
}

/** Settings over these stored rows, on a site that does or does not send email. */
function settingsOn(
  sends: boolean,
  rows: Row[] = []
): {
  settings: NoticeSettings;
  writes: Row[];
  asked: ReturnType<typeof vi.fn>;
} {
  const { db, writes } = memoryDb(rows);
  const asked = vi.fn(async () => sends);
  return {
    settings: new NoticeSettings(db, { siteSendsEmail: asked }),
    writes,
    asked,
  };
}

const NO_EMAIL_REFUSAL =
  "A critical alert always reaches your Inbox while email isn't set up on this site.";

describe("a critical kind on a site that cannot send email", () => {
  it("reads In the app on and locked over a stored off, and lists it in the Inbox; read as stored where the site sends email", async () => {
    const turnedOff = (): Row[] => [
      { kind: "test.stopped", inApp: false, email: null },
    ];
    registerNoticeKind(stopped);
    const kind = registeredNoticeKind("test.stopped")!;

    const none = settingsOn(false, turnedOff());
    const [row] = await none.settings.list("alice", [kind]);
    expect([row?.inApp, row?.email, row?.locked]).toEqual([
      true,
      true,
      { inApp: true, email: false },
    ]);
    // Only by email would it have reached her, and none goes.
    expect(
      (await none.settings.shownInApp("alice", [kind])).map(each => each.key)
    ).toEqual(["test.stopped"]);

    // The same stored row where the site sends email: her off stands.
    const sending = settingsOn(true, turnedOff());
    const [stands] = await sending.settings.list("alice", [kind]);
    expect([stands?.inApp, stands?.email, stands?.locked]).toEqual([
      false,
      true,
      { inApp: false, email: true },
    ]);
    expect(await sending.settings.shownInApp("alice", [kind])).toEqual([]);
  });

  it("refuses In the app off, writing nothing; accepted where the site sends email", async () => {
    registerNoticeKind(stopped);
    const kind = registeredNoticeKind("test.stopped")!;

    const none = settingsOn(false);
    await expect(
      none.settings.update("alice", kind, { inApp: false })
    ).rejects.toMatchObject({ code: "CONFLICT", message: NO_EMAIL_REFUSAL });
    expect(none.writes).toEqual([]);

    const sending = settingsOn(true);
    const saved = await sending.settings.update("alice", kind, {
      inApp: false,
    });
    expect([saved.inApp, saved.email]).toEqual([false, true]);
    expect(sending.writes).toEqual([
      { kind: "test.stopped", inApp: false, email: null },
    ]);
  });

  it("leaves a kind that is not critical free to turn off, and asks whether the site sends email only where a critical kind would be hidden", async () => {
    registerNoticeKind(assigned);
    registerNoticeKind(stopped);
    const plain = registeredNoticeKind("test.assigned")!;
    const kind = registeredNoticeKind("test.stopped")!;

    const none = settingsOn(false);
    const saved = await none.settings.update("alice", plain, { inApp: false });
    expect([saved.inApp, saved.locked.inApp]).toEqual([false, false]);
    expect(await none.settings.shownInApp("alice", [plain])).toEqual([]);
    expect(none.asked).not.toHaveBeenCalled();

    // A critical kind in the app by its default: listed whatever the answer,
    // so the Inbox's counts never wait on it.
    const shown = settingsOn(false);
    expect(
      (await shown.settings.shownInApp("alice", [plain, kind])).map(
        each => each.key
      )
    ).toEqual(["test.assigned", "test.stopped"]);
    expect(shown.asked).not.toHaveBeenCalled();
  });
});

/**
 * A critical alert whose email the site can turn off, as the scheduled work
 * alert's follows "Email system alerts": `site` is what its switch reads.
 */
function switchedKind(site: "on" | "off") {
  return defineNoticeKind({
    key: "test.switched",
    intent: "operational",
    critical: true,
    label: "Switched",
    subjectType: "thing",
    data: z.object({ title: z.string() }),
    render: data => ({ title: data.title }),
    channels: { inApp: true, email: true, emailTiming: "immediate" },
    siteEmail: async () => site,
  });
}

describe("a critical kind whose site switch over its email is off", () => {
  it("reads In the app on and locked over a stored off, and lists it in the Inbox; read as stored while the switch is on", async () => {
    const turnedOff = (): Row[] => [
      { kind: "test.switched", inApp: false, email: null },
    ];
    // The site sends email: only the kind's own switch differs.
    registerNoticeKind(switchedKind("off"));
    const off = registeredNoticeKind("test.switched")!;
    const held = settingsOn(true, turnedOff());
    const [row] = await held.settings.list("alice", [off]);
    expect([row?.inApp, row?.locked.inApp, row?.siteEmail]).toEqual([
      true,
      true,
      "off",
    ]);
    expect(
      (await held.settings.shownInApp("alice", [off])).map(each => each.key)
    ).toEqual(["test.switched"]);

    // The control: the same stored row with the switch on, her off stands.
    clearNoticeKindsForTests();
    registerNoticeKind(switchedKind("on"));
    const on = registeredNoticeKind("test.switched")!;
    const stands = settingsOn(true, turnedOff());
    const [standing] = await stands.settings.list("alice", [on]);
    expect([standing?.inApp, standing?.locked.inApp]).toEqual([false, false]);
    expect(await stands.settings.shownInApp("alice", [on])).toEqual([]);
  });

  it("refuses In the app off, writing nothing; accepted while the switch is on", async () => {
    registerNoticeKind(switchedKind("off"));
    const off = registeredNoticeKind("test.switched")!;
    const held = settingsOn(true);
    await expect(
      held.settings.update("alice", off, { inApp: false })
    ).rejects.toMatchObject({
      code: "CONFLICT",
      message:
        "A critical alert always reaches your Inbox while its email is turned off for this site.",
    });
    expect(held.writes).toEqual([]);

    clearNoticeKindsForTests();
    registerNoticeKind(switchedKind("on"));
    const on = registeredNoticeKind("test.switched")!;
    const free = settingsOn(true);
    const saved = await free.settings.update("alice", on, { inApp: false });
    expect(saved.inApp).toBe(false);
  });
});

/** The error the adapter throws for a statement MySQL ended as a deadlock. */
function deadlock() {
  return createDatabaseError({
    kind: "deadlock",
    message:
      "upsert operation failed on table 'nextly_notice_settings': Deadlock found when trying to get lock; try restarting transaction",
  });
}

/** A database with Alice's Email stored on, whose upserts fail as `failures` says. */
function racingUpserts(failures: Error[]): {
  db: NoticeSettingsDb;
  upsert: ReturnType<typeof vi.fn>;
} {
  const upsert = vi.fn(async () => {
    const failure = failures.shift();
    if (failure) throw failure;
    return undefined;
  });
  const db: NoticeSettingsDb = {
    tableExists: async () => true,
    select: async <T>() =>
      [{ kind: "test.assigned", inApp: null, email: true }] as T[],
    upsert: upsert as NoticeSettingsDb["upsert"],
    updateCount: async () => 0,
    delete: async () => 0,
  };
  return { db, upsert };
}

describe("a notification setting change the database ends as a deadlock", () => {
  it("is run again from its read, and saves", async () => {
    const { db, upsert } = racingUpserts([deadlock()]);
    registerNoticeKind(assigned);
    const kind = registeredNoticeKind("test.assigned")!;
    await expect(
      new NoticeSettings(db).update("alice", kind, { inApp: false })
    ).resolves.toMatchObject({ kind: "test.assigned" });
    expect(upsert).toHaveBeenCalledTimes(2);
  });

  it("passes any other failure on at once", async () => {
    const { db, upsert } = racingUpserts([
      createDatabaseError({ kind: "unique_violation", message: "duplicate" }),
    ]);
    registerNoticeKind(assigned);
    const kind = registeredNoticeKind("test.assigned")!;
    await expect(
      new NoticeSettings(db).update("alice", kind, { inApp: false })
    ).rejects.toThrow("duplicate");
    expect(upsert).toHaveBeenCalledTimes(1);
  });

  it("gives up after three attempts, with the deadlock", async () => {
    const { db, upsert } = racingUpserts([deadlock(), deadlock(), deadlock()]);
    registerNoticeKind(assigned);
    const kind = registeredNoticeKind("test.assigned")!;
    await expect(
      new NoticeSettings(db).update("alice", kind, { inApp: false })
    ).rejects.toThrow("Deadlock found");
    expect(upsert).toHaveBeenCalledTimes(3);
  });

  it("runs a reset the database ends as a deadlock again, and removes the choices", async () => {
    const remove = vi
      .fn()
      .mockRejectedValueOnce(deadlock())
      .mockResolvedValue(2);
    const db: NoticeSettingsDb = {
      ...racingUpserts([]).db,
      delete: remove as NoticeSettingsDb["delete"],
    };
    await expect(new NoticeSettings(db).reset("alice")).resolves.toBe(2);
    expect(remove).toHaveBeenCalledTimes(2);
  });
});
