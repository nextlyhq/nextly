/**
 * Each person's notification settings, against a real database on every
 * dialect.
 *
 * What only a database can show: that a choice is stored for its person alone
 * and read back by another session, and a choice equal to the defaults leaves
 * no row; that the rules a critical kind and a never-emailed kind carry are
 * held by the write; that In the app off hides a kind from the person's list,
 * counts, marks and kind filter while its email still goes, and Email off
 * stops the email as it is sent; that only kinds the person may receive are
 * offered, a stored choice for any other is ignored; and that a person's
 * settings go with their account, even on a SQLite database whose foreign
 * keys are off, where the table's cascade never runs.
 *
 * The site sends email (a default provider is set up), since what a person
 * may choose for a critical kind depends on it; one case boots a site that
 * cannot, where a critical kind is always in the app whatever is stored.
 *
 * Runs against whichever dialects the integration run configures; CI covers
 * SQLite, PostgreSQL and MySQL.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";

import { defineCollection, text } from "../../../config";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { NOTICE_SETTINGS_TABLE } from "../../../schemas/notice-settings/table-name";
import { ServiceContainer } from "../../../services";
import { sendNoticeEmail, type NoticeEmail } from "../notice-email";
import {
  clearNoticeKindsForTests,
  defineNoticeKind,
  registeredNoticeKind,
  registerNoticeKind,
  type NoticeKind,
} from "../notice-kinds";
import { NoticeSettings, type NoticeSettingsDb } from "../notice-settings";
import { NoticesService, type NoticesDb } from "../notices-service";
import { siteSendsEmail } from "../site-sends-email";

import { SENDING_MAILER, sendEmailFrom } from "./fixtures/sending-site";

let current: TestNextly | undefined;

afterEach(async () => {
  await current?.destroy();
  current = undefined;
  clearNoticeKindsForTests();
});

/** What a person did that involves the reader: in the app and by email. */
const assigned = defineNoticeKind({
  key: "test.assigned",
  intent: "activity",
  label: "Assigned to you",
  subjectType: "thing",
  data: z.object({ title: z.string() }),
  render: data => ({ title: `${data.title} was assigned to you` }),
  channels: { inApp: true, email: true, emailTiming: "ifUnread" },
});

/** A critical alert: never both channels off. */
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

/** A critical alert that is never emailed, so always in the app. */
const silent = defineNoticeKind({
  key: "test.silent",
  intent: "operational",
  critical: true,
  label: "Not sending",
  subjectType: "site",
  data: z.object({ waiting: z.number() }),
  render: data => ({ title: `${data.waiting} waiting` }),
  channels: { inApp: true, email: "never" },
});

/** A critical alert emailed only where a person turns its email on. */
const quiet = defineNoticeKind({
  key: "test.quiet",
  intent: "operational",
  critical: true,
  label: "Quiet",
  subjectType: "thing",
  data: z.object({ title: z.string() }),
  render: data => ({ title: `${data.title} is quiet` }),
  channels: { inApp: true, email: false, emailTiming: "immediate" },
});

/** What only those who may read posts receive. */
const postsReady = defineNoticeKind({
  key: "test.posts-ready",
  intent: "activity",
  label: "Posts ready",
  subjectType: "site",
  data: z.object({ waiting: z.number() }),
  render: data => ({ title: `${data.waiting} posts are ready` }),
  audience: { action: "read", resource: "posts" },
});

/**
 * Every kind of this file, registered one by one so each keeps its own data
 * type; `assignedAs` and `stoppedAs` stand in for theirs, as a later release
 * would.
 */
function registerKinds(
  assignedAs: NoticeKind<{ title: string }> = assigned,
  stoppedAs: NoticeKind<{ title: string }> = stopped
): void {
  registerNoticeKind(assignedAs);
  registerNoticeKind(stoppedAs);
  registerNoticeKind(silent);
  registerNoticeKind(quiet);
  registerNoticeKind(postsReady);
}

beforeEach(() => {
  registerKinds();
});

const POSTS = defineCollection({
  slug: "posts",
  fields: [text({ name: "title" })],
});

/**
 * The instance and its people; the first account made is its super admin.
 * The site sends email unless `sendsEmail` is false, when no provider is
 * set up at all.
 */
async function boot(
  dialect: TestDialect,
  { sendsEmail = true }: { sendsEmail?: boolean } = {}
): Promise<{ notices: NoticesService; people: Record<string, string> }> {
  current = await createTestNextly({
    dialect,
    collections: [POSTS],
    ...(sendsEmail ? { plugins: [SENDING_MAILER] } : {}),
  });
  if (sendsEmail) await sendEmailFrom(current);
  const nextly = current.nextly as unknown as {
    users: {
      create: (a: { data: Record<string, unknown> }) => Promise<{
        item: { id: string };
      }>;
    };
  };
  const people: Record<string, string> = {};
  for (const name of ["root", "alice", "bob"]) {
    const made = await nextly.users.create({
      data: {
        email: `${name}@example.com`,
        password: "Password123!",
        name,
        isActive: true,
      },
    });
    people[name] = made.item.id;
  }
  return {
    notices: current.getService("noticesService") as NoticesService,
    people,
  };
}

/** Another session's view: a new service over the same database. */
function secondSession(): NoticesService {
  return new NoticesService({
    db: current!.adapter as unknown as NoticesDb,
  });
}

/**
 * Another session whose settings writes each wait until `count` of them have
 * read the row: the interleaving two quick presses can have, made certain
 * rather than left to how the calls happen to be scheduled.
 */
function racingSession(count: number): NoticesService {
  const adapter = current!.adapter;
  let arrived = 0;
  let release: () => void = () => undefined;
  const allRead = new Promise<void>(resolve => {
    release = resolve;
  });
  const upsert = adapter.upsert.bind(adapter);
  const db = new Proxy(adapter, {
    get(target, property) {
      if (property === "upsert") {
        return async (...args: Parameters<typeof upsert>) => {
          // A write comes after its read: once `count` have arrived, every
          // one of them has read the row before any writes it.
          if (args[0] === NOTICE_SETTINGS_TABLE) {
            arrived += 1;
            if (arrived >= count) release();
            await allRead;
          }
          return upsert(...args);
        };
      }
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return new NoticesService({ db: db as unknown as NoticesDb });
}

/** This person's settings rows, by kind, for the kinds of this file. */
async function rowsOf(
  notices: NoticesService,
  userId: string
): Promise<Record<string, [boolean, boolean]>> {
  const rows = await notices.settingsOf(userId);
  return Object.fromEntries(
    rows
      .filter(row => row.kind.startsWith("test."))
      .map(row => [row.kind, [row.inApp, row.email]])
  );
}

/**
 * Each stored row's two switches as stored: null where the default is
 * followed. Every row, or only those of `kind` where one is named.
 */
async function storedSwitches(
  kind?: string
): Promise<Array<[boolean | null, boolean | null]>> {
  const rows = await current!.adapter.select<{
    inApp: unknown;
    email: unknown;
  }>(NOTICE_SETTINGS_TABLE, {
    columns: ["inApp", "email"],
    where:
      kind === undefined
        ? undefined
        : { and: [{ column: "kind", op: "=", value: kind }] },
  });
  const read = (value: unknown): boolean | null =>
    value === null || value === undefined ? null : Boolean(Number(value));
  return rows.map(row => [read(row.inApp), read(row.email)]);
}

/** How many choices are stored, for anyone. */
async function storedCount(): Promise<number> {
  return current!.adapter.count(NOTICE_SETTINGS_TABLE);
}

/** A notice email that would send any notice, through a capturing sender. */
const TEST_EMAIL: NoticeEmail = {
  slug: "test:notice-email",
  name: "test",
  message: notice => ({
    subject: `About ${notice.kind}`,
    html: "<p>hi</p>",
    plainText: "hi",
  }),
};

/** Send a notice's email as its job would, and say whether it was handed over. */
async function emailed(noticeId: string): Promise<boolean> {
  let sent = false;
  await sendNoticeEmail(
    TEST_EMAIL,
    {
      db: current!.adapter as unknown as NoticesDb,
      email: {
        isConfigured: async () => true,
        send: async () => {
          sent = true;
          return { success: true, messageId: "captured" } as never;
        },
      },
    },
    noticeId
  );
  return sent;
}

describe.each(getConfiguredTestDialects())(
  "notification settings (%s)",
  dialect => {
    it("saves a choice for its person alone, reads it back in another session, and resets", async () => {
      const { notices, people } = await boot(dialect);
      const [alice, bob] = [people.alice!, people.bob!];
      expect((await rowsOf(notices, alice))["test.assigned"]).toEqual([
        true,
        true,
      ]);

      const saved = await notices.updateSetting(alice, "test.assigned", {
        inApp: false,
      });
      expect([saved.inApp, saved.email]).toEqual([false, true]);
      expect((await rowsOf(secondSession(), alice))["test.assigned"]).toEqual([
        false,
        true,
      ]);
      // Bob's are his own.
      expect((await rowsOf(secondSession(), bob))["test.assigned"]).toEqual([
        true,
        true,
      ]);

      await notices.updateSetting(alice, "test.stopped", { email: false });
      expect(await storedCount()).toBe(2);
      expect(await notices.resetSettings(alice)).toBe(2);
      expect(await storedCount()).toBe(0);
      expect(await rowsOf(secondSession(), alice)).toMatchObject({
        "test.assigned": [true, true],
        "test.stopped": [true, true],
      });
    });

    it("keeps no row for a choice equal to the kind's defaults", async () => {
      const { notices, people } = await boot(dialect);
      const alice = people.alice!;
      await notices.updateSetting(alice, "test.assigned", { email: false });
      expect(await storedCount()).toBe(1);
      await notices.updateSetting(alice, "test.assigned", { email: true });
      expect(await storedCount()).toBe(0);
    });

    it("stores only the switches changed, and removes the row once both follow their defaults again", async () => {
      const { notices, people } = await boot(dialect);
      const alice = people.alice!;
      await notices.updateSetting(alice, "test.assigned", { email: false });
      // In the app was not changed: it follows its default.
      expect(await storedSwitches()).toEqual([[null, false]]);
      await notices.updateSetting(alice, "test.assigned", { inApp: false });
      expect(await storedSwitches()).toEqual([[false, false]]);
      // Back at its default, In the app follows it again.
      await notices.updateSetting(alice, "test.assigned", { inApp: true });
      expect(await storedSwitches()).toEqual([[null, false]]);
      await notices.updateSetting(alice, "test.assigned", { email: true });
      expect(await storedCount()).toBe(0);
    });

    it("says a choice is still the person's own where a later default matches it, until reset", async () => {
      const { notices, people } = await boot(dialect);
      const alice = people.alice!;
      const kindOf = async () =>
        (await notices.settingsOf(alice)).find(
          row => row.kind === "test.assigned"
        )!;
      expect((await kindOf()).overridden).toBe(false);
      await notices.updateSetting(alice, "test.assigned", { email: false });
      // A later release turns the kind's email off by default.
      clearNoticeKindsForTests();
      registerKinds(
        defineNoticeKind({
          ...assigned,
          channels: {
            inApp: true,
            email: false,
            emailTiming: "ifUnread",
          },
        })
      );
      const matched = await kindOf();
      expect([matched.email, matched.defaults.email]).toEqual([false, false]);
      // Still theirs, so Reset has it to undo.
      expect(matched.overridden).toBe(true);
      expect(await notices.resetSettings(alice)).toBe(1);
      expect((await kindOf()).overridden).toBe(false);
    });

    it("follows a default that changes later on the switch the person never changed", async () => {
      const { notices, people } = await boot(dialect);
      const alice = people.alice!;
      await notices.updateSetting(alice, "test.assigned", { email: false });
      // A later release turns the kind's In the app off by default.
      clearNoticeKindsForTests();
      registerKinds(
        defineNoticeKind({
          ...assigned,
          channels: {
            inApp: false,
            email: true,
            emailTiming: "ifUnread",
          },
        })
      );
      expect((await rowsOf(notices, alice))["test.assigned"]).toEqual([
        false,
        false,
      ]);
    });

    it("keeps a switch as the rules showed it when the person changes the other", async () => {
      const { notices, people } = await boot(dialect);
      const alice = people.alice!;
      await notices.updateSetting(alice, "test.stopped", { inApp: false });
      // A later release turns the critical kind's email off by default, so
      // In the app shows on, and locked, over the off still stored.
      clearNoticeKindsForTests();
      registerKinds(
        assigned,
        defineNoticeKind({
          ...stopped,
          channels: { inApp: true, email: false, emailTiming: "immediate" },
        })
      );
      expect((await rowsOf(notices, alice))["test.stopped"]).toEqual([
        true,
        false,
      ]);
      // Email on leaves In the app as the person saw it, not the stored off.
      const saved = await notices.updateSetting(alice, "test.stopped", {
        email: true,
      });
      expect([saved.inApp, saved.email]).toEqual([true, true]);
      expect((await rowsOf(secondSession(), alice))["test.stopped"]).toEqual([
        true,
        true,
      ]);
      // In the app shown at its default follows it again.
      expect(await storedSwitches()).toEqual([[null, true]]);
    });

    it("keeps both of two quick changes to one kind's two switches", async () => {
      const { people } = await boot(dialect);
      const alice = people.alice!;
      // Each reads the row before either writes it, as two quick presses
      // can: a write of both switches then loses one.
      const first = racingSession(2);
      await Promise.all([
        first.updateSetting(alice, "test.assigned", { inApp: false }),
        first.updateSetting(alice, "test.assigned", { email: false }),
      ]);
      expect((await rowsOf(secondSession(), alice))["test.assigned"]).toEqual([
        false,
        false,
      ]);
      // Both back the same way leave no row.
      const second = racingSession(2);
      await Promise.all([
        second.updateSetting(alice, "test.assigned", { email: true }),
        second.updateSetting(alice, "test.assigned", { inApp: true }),
      ]);
      expect(await storedCount()).toBe(0);
    });

    it("never stores a critical kind with both off, from two quick changes that each leave one on", async () => {
      const { notices, people } = await boot(dialect);
      const alice = people.alice!;
      const racing = racingSession(2);
      await Promise.all([
        racing.updateSetting(alice, "test.stopped", { inApp: false }),
        racing.updateSetting(alice, "test.stopped", { email: false }),
      ]);
      // In the app is the switch the rules keep: back to following its
      // default, which is on.
      expect(await storedSwitches()).toEqual([[null, false]]);
      // Email back on leaves In the app as the person saw it: on.
      await notices.updateSetting(alice, "test.stopped", { email: true });
      expect((await rowsOf(secondSession(), alice))["test.stopped"]).toEqual([
        true,
        true,
      ]);
    });

    it("keeps a critical kind on one way where a switch left at an off default is the other", async () => {
      const { notices, people } = await boot(dialect);
      const alice = people.alice!;
      // Email on, against its default; then, at once, In the app off and
      // Email back to its default, off. Each passes alone; together both
      // stand off, one of them only by its default.
      await notices.updateSetting(alice, "test.quiet", { email: true });
      const racing = racingSession(2);
      await Promise.all([
        racing.updateSetting(alice, "test.quiet", { inApp: false }),
        racing.updateSetting(alice, "test.quiet", { email: false }),
      ]);
      expect((await rowsOf(secondSession(), alice))["test.quiet"]).toEqual([
        true,
        false,
      ]);
      // Both now follow the defaults, so no row is kept.
      expect(await storedCount()).toBe(0);
    });

    it("keeps a switch a change leaves undefined as it stands", async () => {
      const { notices, people } = await boot(dialect);
      const alice = people.alice!;
      await notices.updateSetting(alice, "test.assigned", { inApp: false });
      const saved = await notices.updateSetting(alice, "test.assigned", {
        inApp: undefined,
        email: false,
      });
      expect([saved.inApp, saved.email]).toEqual([false, false]);
      expect((await rowsOf(secondSession(), alice))["test.assigned"]).toEqual([
        false,
        false,
      ]);
    });

    it("never lets a critical kind have both off, locking the one left, and never emails a kind that can't be", async () => {
      const { notices, people } = await boot(dialect);
      const alice = people.alice!;
      const off = await notices.updateSetting(alice, "test.stopped", {
        email: false,
      });
      expect([off.inApp, off.email, off.locked]).toEqual([
        true,
        false,
        { inApp: true, email: false },
      ]);
      // Refused as both off, the rule under test: the site sends email, so
      // not as a critical kind kept in the app for want of email.
      const bothOff = {
        code: "CONFLICT",
        logContext: { reason: "notice-setting-critical-both-off" },
      };
      await expect(
        notices.updateSetting(alice, "test.stopped", { inApp: false })
      ).rejects.toMatchObject(bothOff);
      await expect(
        notices.updateSetting(alice, "test.stopped", {
          inApp: false,
          email: false,
        })
      ).rejects.toMatchObject(bothOff);
      // The refused writes changed nothing.
      expect((await rowsOf(notices, alice))["test.stopped"]).toEqual([
        true,
        false,
      ]);

      // Never emailed: Email off and locked, In the app on and locked.
      const [row] = (await notices.settingsOf(alice)).filter(
        each => each.kind === "test.silent"
      );
      expect([row?.inApp, row?.email, row?.emailTiming, row?.locked]).toEqual([
        true,
        false,
        null,
        { inApp: true, email: true },
      ]);
      await expect(
        notices.updateSetting(alice, "test.silent", { email: true })
      ).rejects.toMatchObject({
        code: "CONFLICT",
        logContext: { reason: "notice-setting-never-emailed" },
      });
      await expect(
        notices.updateSetting(alice, "test.silent", { inApp: false })
      ).rejects.toMatchObject(bothOff);
      // Only the critical kind's one allowed change is stored.
      expect(await storedCount()).toBe(1);
    });

    it("keeps a critical kind in the app on a site that cannot send email: a stored off reads on and locked, turning it off is refused, and its items are listed", async () => {
      const { notices, people } = await boot(dialect, { sendsEmail: false });
      const alice = people.alice!;
      // The control: no provider is set up, and the site says so.
      expect(await siteSendsEmail()).toBe(false);
      // In the app off, stored while the site still sent email: another
      // session that saw it sending, writing the same table.
      const whileSending = new NoticeSettings(
        current!.adapter as unknown as NoticeSettingsDb,
        { siteSendsEmail: async () => true }
      );
      // The kind as the service hands it over: read back from the registry.
      const registered = registeredNoticeKind("test.stopped");
      expect(registered).toBeDefined();
      await whileSending.update(alice, registered!, { inApp: false });
      // A kind that is not critical, turned off here: the rule leaves it off.
      await notices.updateSetting(alice, "test.assigned", { inApp: false });
      expect(await storedSwitches("test.stopped")).toEqual([[false, null]]);

      // The stored off reads on, and locked; still the person's own choice.
      const row = (await notices.settingsOf(alice)).find(
        each => each.kind === "test.stopped"
      );
      expect([row?.inApp, row?.email, row?.locked, row?.overridden]).toEqual([
        true,
        true,
        { inApp: true, email: false },
        true,
      ]);
      expect((await rowsOf(notices, alice))["test.assigned"]).toEqual([
        false,
        true,
      ]);

      // In the app off is refused even with Email on, which a site that
      // sends email allows; and the refusals write nothing.
      const noEmail = {
        code: "CONFLICT",
        publicMessage:
          "A critical alert always reaches your Inbox while email isn't set up on this site.",
        logContext: { reason: "notice-setting-critical-no-email" },
      };
      await expect(
        notices.updateSetting(alice, "test.stopped", { inApp: false })
      ).rejects.toMatchObject(noEmail);
      await expect(
        notices.updateSetting(alice, "test.stopped", {
          inApp: false,
          email: true,
        })
      ).rejects.toMatchObject(noEmail);
      expect(await storedSwitches("test.stopped")).toEqual([[false, null]]);

      // Its items are in her Inbox; the kind she turned off stays out.
      const { id } = await notices.record({
        kind: stopped,
        userId: alice,
        subjectId: "d1",
        occurrence: "1",
        data: { title: "Spring" },
      });
      await notices.record({
        kind: assigned,
        userId: alice,
        subjectId: "d2",
        occurrence: "1",
        data: { title: "Summer" },
      });
      const listed = await notices.find({ userId: alice });
      expect([listed.total, listed.rows.map(each => each.id)]).toEqual([
        1,
        [id],
      ]);
      expect((await notices.counts(alice)).total).toBe(1);
      const offered = (await notices.kinds(alice)).map(kind => kind.key);
      expect([
        offered.includes("test.stopped"),
        offered.includes("test.assigned"),
      ]).toEqual([true, false]);
    });

    it.each([
      [true, true],
      [true, false],
      [false, true],
      [false, false],
    ])(
      "with In the app %s and Email %s, shows and emails the kind as they say",
      async (inApp, email) => {
        const { notices, people } = await boot(dialect);
        const alice = people.alice!;
        await notices.updateSetting(alice, "test.assigned", { inApp, email });
        const { id } = await notices.record({
          kind: assigned,
          userId: alice,
          subjectId: "d1",
          occurrence: "1",
          data: { title: "Spring" },
        });
        const listed = (await notices.find({ userId: alice })).total;
        const counts = await notices.counts(alice);
        const offered = (await notices.kinds(alice)).map(kind => kind.key);
        expect([listed, counts.total, counts.forYou]).toEqual(
          inApp ? [1, 1, 1] : [0, 0, 0]
        );
        expect(offered.includes("test.assigned")).toBe(inApp);
        // The item is still recorded, and its email follows Email alone.
        // Asked while it is unread: an email that waits to be read is not
        // sent once it was.
        expect(await emailed(id!)).toBe(email);
        // Hidden, it cannot be marked either.
        expect(await notices.markRead({ userId: alice, ids: [id!] })).toBe(
          inApp ? 1 : 0
        );
        // Turned back on, the item is there again, its read state kept.
        await notices.updateSetting(alice, "test.assigned", { inApp: true });
        const [row] = (await notices.find({ userId: alice })).rows;
        expect(row?.id).toBe(id);
        expect(row?.readAt !== null).toBe(inApp);
      }
    );

    it("offers only the kinds the person may receive, and ignores a stored choice for any other", async () => {
      const { notices, people } = await boot(dialect);
      const [root, alice] = [people.root!, people.alice!];
      // The super admin may receive the posts kind; Alice may not.
      expect(Object.keys(await rowsOf(notices, root))).toContain(
        "test.posts-ready"
      );
      expect(Object.keys(await rowsOf(notices, alice))).not.toContain(
        "test.posts-ready"
      );
      await expect(
        notices.updateSetting(alice, "test.posts-ready", { email: false })
      ).rejects.toMatchObject({ code: "NOT_FOUND" });

      // Root's stored choice for a kind that is then unregistered, as a
      // removed plugin's would be: kept out of the section, and out of reach.
      await notices.updateSetting(root, "test.posts-ready", { email: false });
      clearNoticeKindsForTests();
      registerNoticeKind(assigned);
      registerNoticeKind(stopped);
      registerNoticeKind(silent);
      expect(Object.keys(await rowsOf(notices, root))).toEqual([
        "test.assigned",
        "test.stopped",
        "test.silent",
      ]);
      await expect(
        notices.updateSetting(root, "test.posts-ready", { email: true })
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
    });

    it("follows a person's roles: a kind they lose stops being offered, and their choice for it holds again when it returns", async () => {
      const { notices, people } = await boot(dialect);
      const alice = people.alice!;
      const nextly = current!.nextly as unknown as {
        permissions: {
          find: (a: { limit: number }) => Promise<{
            items: { id: string; slug: string }[];
          }>;
        };
        roles: {
          create: (a: { data: Record<string, unknown> }) => Promise<{
            item: { id: string };
          }>;
        };
      };
      const read = (await nextly.permissions.find({ limit: 300 })).items.find(
        p => p.slug === "read-posts"
      );
      const role = await nextly.roles.create({
        data: { name: "Reader", slug: "reader", permissionIds: [read!.id] },
      });
      const roles = new ServiceContainer(current!.adapter).userRoles;
      await roles.assignRoleToUser(alice, role.item.id);
      await notices.updateSetting(alice, "test.posts-ready", { email: false });
      expect((await rowsOf(notices, alice))["test.posts-ready"]).toEqual([
        true,
        false,
      ]);

      await roles.unassignRoleFromUser(alice, role.item.id);
      expect(Object.keys(await rowsOf(notices, alice))).not.toContain(
        "test.posts-ready"
      );
      await roles.assignRoleToUser(alice, role.item.id);
      expect((await rowsOf(notices, alice))["test.posts-ready"]).toEqual([
        true,
        false,
      ]);
    });

    it("deletes a person's settings with their account, and no one else's", async () => {
      await expectDeletionTakesOnlyTheirs(await boot(dialect));
    });
  }
);

describe("notification settings on SQLite with its foreign keys off", () => {
  // A SQLite database may run with its foreign keys off, and then the
  // table's cascade never runs: the account deletion has to remove the
  // person's settings itself. Turned off after boot, since the SQLite
  // driver starts with them on and the adapter's `foreignKeys: false` only
  // leaves them as the driver set them.
  it("still deletes a person's settings with their account, and no one else's", async () => {
    const booted = await boot("sqlite");
    await current!.adapter.executeQuery("PRAGMA foreign_keys = OFF");
    const [pragma] = await current!.adapter.executeQuery<{
      foreign_keys: number;
    }>("PRAGMA foreign_keys");
    expect(pragma?.foreign_keys).toBe(0);
    await expectDeletionTakesOnlyTheirs(booted);
    // Still off once the account is gone, so no cascade did the work.
    const [after] = await current!.adapter.executeQuery<{
      foreign_keys: number;
    }>("PRAGMA foreign_keys");
    expect(after?.foreign_keys).toBe(0);
  });
});

/** Alice's account goes, and with it her settings; Bob's stay. */
async function expectDeletionTakesOnlyTheirs({
  notices,
  people,
}: Awaited<ReturnType<typeof boot>>): Promise<void> {
  const [alice, bob] = [people.alice!, people.bob!];
  await notices.updateSetting(alice, "test.assigned", { email: false });
  await notices.updateSetting(bob, "test.assigned", { email: false });
  expect(await storedCount()).toBe(2);
  await current!.nextly.users.delete({ id: alice });
  const left = await current!.adapter.select<{ userId: string }>(
    NOTICE_SETTINGS_TABLE,
    { columns: ["userId"] }
  );
  expect(left.map(row => row.userId)).toEqual([bob]);
}
