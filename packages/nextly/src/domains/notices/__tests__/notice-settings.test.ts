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
});
