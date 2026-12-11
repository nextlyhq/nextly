/**
 * New submissions in the Inbox of the people a form names, on a real boot:
 * each named person who may read submissions gets one row per form, with the
 * count of its unread submissions; a named person who may not read them, the
 * person who submitted and a form naming no one get nothing; a submission
 * stored as spam, or one whose write rolls back, records nothing. Each
 * person's Inbox is read through core's own route, with their own session.
 */

// Set before the harness boots: core's routes verify the session with it.
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { definePlugin } from "@nextlyhq/plugin-sdk";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { ServiceContainer } from "nextly";
import { buildClaims, signAccessToken } from "nextly/auth";
import { createDynamicHandlers } from "nextly/runtime";
import { afterEach, describe, expect, it } from "vitest";

import { NEW_SUBMISSIONS_KIND_KEY } from "../notices/submission-inbox";
import { formBuilder } from "../plugin";

const SUBMISSIONS = "form-submissions";

/**
 * Whether the refusing plugin below refuses the next submission's write, and
 * how many writes it has refused: core answers a hook's error with its own
 * generic one, so the count is what shows the refusal caused the rollback.
 */
const refuse = { next: false, refused: 0 };

/** A plugin whose in-transaction hook can refuse a submission, so it rolls back. */
const refuser = definePlugin({
  name: "@test/submission-refuser",
  version: "1.0.0",
  nextly: ">=0.0.0",
  init: ctx => {
    ctx.hooks.onInTransaction(SUBMISSIONS, () => {
      if (refuse.next) {
        refuse.next = false;
        refuse.refused += 1;
        throw new Error("refused for the test");
      }
    });
  },
});

/** A created row's id, which these collections store as a string. */
function idOf(item: Record<string, unknown>): string {
  const id = item.id;
  if (typeof id !== "string") throw new Error("a created row has no id");
  return id;
}

let current: TestNextly | undefined;
afterEach(async () => {
  refuse.next = false;
  refuse.refused = 0;
  const instance = current;
  current = undefined;
  await instance?.destroy();
});

/** One row of a person's Inbox, as core's route answers it. */
interface InboxRow {
  kind: string;
  title: string;
  subject: { type: string; id: string; link: string | null };
  group: { key: string; count: number } | null;
  source: { plugin: string; label: string } | null;
}

describe.each(getConfiguredTestDialects())(
  "New submissions in the Inbox (%s)",
  dialect => {
    async function boot(seedPublic = false) {
      const fb = formBuilder();
      current = await createTestNextly({
        dialect,
        plugins: [fb.plugin, refuser],
        ...(seedPublic ? { seedPublic: true } : {}),
      });
      return current;
    }

    async function person(t: TestNextly, name: string): Promise<string> {
      const created = await t.nextly.users.create({
        email: `${name}@example.com`,
        password: "Password123!",
        data: { name, isActive: true },
      });
      return created.item.id;
    }

    /** How many roles `grant` has made, numbering the next. */
    let roles = 0;

    /** Gives `userId` a role holding exactly the permissions named. */
    async function grant(t: TestNextly, userId: string, slugs: string[]) {
      const permissions = await t.nextly.permissions.find({ limit: 500 });
      const ids = slugs.map(slug => {
        const found = permissions.items.find(item => item.slug === slug);
        if (found === undefined) throw new Error(`${slug} is not seeded`);
        return found.id;
      });
      roles += 1;
      const role = await t.nextly.roles.create({
        data: { name: `Role ${roles}`, slug: `r-${roles}`, permissionIds: ids },
      });
      const assigned = await new ServiceContainer(
        t.adapter
      ).userRoles.assignRoleToUser(userId, role.item.id);
      expect(assigned.success).toBe(true);
    }

    /** A published form naming `tell` in its Inbox choice. */
    async function form(
      t: TestNextly,
      slug: string,
      name: string,
      tell: string[]
    ): Promise<string> {
      const created = await t.nextly.create({
        collection: "forms",
        data: {
          name,
          slug,
          status: "published",
          fields: [{ type: "text", name: "message", label: "Message" }],
          settings: { inboxRecipients: tell },
        },
      });
      return idOf(created.item);
    }

    /** A submission stored as the site's code stores one, by no one. */
    async function submit(
      t: TestNextly,
      formId: string,
      status = "new"
    ): Promise<string> {
      const created = await t.nextly.create({
        collection: SUBMISSIONS,
        data: {
          form: formId,
          data: { message: "Hello" },
          status,
          submittedAt: new Date(),
        },
      });
      return idOf(created.item);
    }

    async function sessionOf(t: TestNextly, userId: string): Promise<string> {
      const user = await t.nextly.users.findByID({ id: userId });
      if (user === null) throw new Error(`no user ${userId}`);
      const token = await signAccessToken(
        buildClaims({
          userId,
          email: user.email,
          name: user.name ?? "",
          image: null,
          roleIds: [],
          sessionEpoch: 0,
        }),
        process.env.NEXTLY_SECRET ?? ""
      );
      return `nextly_session=${token}`;
    }

    /** One of core's routes, through its handler, with a session or none. */
    async function call(
      method: "GET" | "POST",
      path: string[],
      cookie: string | undefined,
      body?: unknown,
      query = ""
    ): Promise<Response> {
      const handlers = createDynamicHandlers();
      const request = new Request(
        `http://localhost/api/${path.join("/")}${query}`,
        {
          method,
          headers: {
            origin: "http://localhost",
            "content-type": "application/json",
            ...(cookie === undefined ? {} : { cookie }),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        }
      );
      const context = { params: Promise.resolve({ params: path }) };
      return handlers[method](request, context);
    }

    /** The new-submission rows in `userId`'s For you tab. */
    async function inboxOf(t: TestNextly, userId: string): Promise<InboxRow[]> {
      const response = await call(
        "GET",
        ["notices"],
        await sessionOf(t, userId),
        undefined,
        "?tab=for-you"
      );
      expect(response.status, await response.clone().text()).toBe(200);
      const body = (await response.json()) as { items: InboxRow[] };
      return body.items.filter(row => row.kind === NEW_SUBMISSIONS_KIND_KEY);
    }

    /** An owner, two people who may read submissions and one who may not. */
    async function people(t: TestNextly) {
      const owner = await person(t, "owner");
      const ann = await person(t, "ann");
      const ben = await person(t, "ben");
      const cal = await person(t, "cal");
      await grant(t, ann, [`read-${SUBMISSIONS}`, "read-forms"]);
      await grant(t, ben, [`read-${SUBMISSIONS}`, "read-forms"]);
      // May read forms, but not their submissions.
      await grant(t, cal, ["read-forms"]);
      return { owner, ann, ben, cal };
    }

    it("tells each person a form names, one row per form with its count, linked to its submissions", async () => {
      const t = await boot();
      const { owner, ann, ben } = await people(t);
      const contact = await form(t, "contact", "Contact form", [ann, ben]);
      const survey = await form(t, "survey", "Survey", []);

      await submit(t, contact);
      await submit(t, contact);
      await submit(t, contact);
      await submit(t, survey);

      for (const named of [ann, ben]) {
        const rows = await inboxOf(t, named);
        expect(rows, JSON.stringify(rows)).toHaveLength(1);
        expect(rows[0]?.title).toBe("3 new submissions on Contact form");
        expect(rows[0]?.group?.count).toBe(3);
        expect(rows[0]?.subject).toMatchObject({
          type: "form",
          id: contact,
          link: `/admin/collections/forms/${encodeURIComponent(contact)}/submissions`,
        });
        expect(rows[0]?.source?.plugin).toBe("@nextlyhq/plugin-form-builder");
      }
      // Named by no form: told nothing, the Survey naming no one included.
      expect(await inboxOf(t, owner)).toEqual([]);
    });

    it("says one submission in the singular", async () => {
      const t = await boot();
      const { ann } = await people(t);
      const contact = await form(t, "contact", "Contact form", [ann]);
      await submit(t, contact);
      const rows = await inboxOf(t, ann);
      expect(rows.map(row => row.title)).toEqual([
        "New submission on Contact form",
      ]);
    });

    it("never tells a named person who may not read submissions", async () => {
      const t = await boot();
      const { ann, cal } = await people(t);
      const contact = await form(t, "contact", "Contact form", [ann, cal]);
      await submit(t, contact);
      expect(await inboxOf(t, cal)).toEqual([]);
      // The same submission reached the named person who may read it.
      expect(await inboxOf(t, ann)).toHaveLength(1);
    });

    it("does not tell the person who submitted", async () => {
      const t = await boot();
      const { ann, ben } = await people(t);
      const contact = await form(t, "contact", "Contact form", [ann, ben]);
      // Ann may also create submissions, so core's entry route takes hers.
      await grant(t, ann, [`create-${SUBMISSIONS}`]);
      // Ann submits through core's entry route, signed in.
      const created = await call(
        "POST",
        ["collections", SUBMISSIONS, "entries"],
        await sessionOf(t, ann),
        { form: contact, data: { message: "From Ann" }, status: "new" }
      );
      expect(created.status, await created.clone().text()).toBeLessThan(300);
      expect(await inboxOf(t, ann)).toEqual([]);
      expect((await inboxOf(t, ben)).map(row => row.title)).toEqual([
        "New submission on Contact form",
      ]);
    });

    it("records nothing for a submission stored as spam", async () => {
      const t = await boot();
      const { ann } = await people(t);
      const contact = await form(t, "contact", "Contact form", [ann]);
      await submit(t, contact, "spam");
      expect(await inboxOf(t, ann)).toEqual([]);
      // A real one after it still reaches her.
      await submit(t, contact);
      expect(await inboxOf(t, ann)).toHaveLength(1);
    });

    it("records nothing for a submission whose write rolls back", async () => {
      const t = await boot();
      const { ann } = await people(t);
      const contact = await form(t, "contact", "Contact form", [ann]);
      refuse.next = true;
      await expect(submit(t, contact)).rejects.toThrow();
      // The write failed because the hook refused it, inside its transaction.
      expect(refuse.refused).toBe(1);
      expect(await inboxOf(t, ann)).toEqual([]);
      // The next, which commits, is told.
      await submit(t, contact);
      expect(await inboxOf(t, ann)).toHaveLength(1);
    });

    it("lists the kind in a person's settings, in the app on and email off", async () => {
      const t = await boot();
      const { ann } = await people(t);
      const response = await call(
        "GET",
        ["notices", "settings"],
        await sessionOf(t, ann)
      );
      expect(response.status, await response.clone().text()).toBe(200);
      const text = await response.text();
      expect(text).toContain(NEW_SUBMISSIONS_KIND_KEY);
      const body = JSON.parse(text) as unknown;
      const entry = findKind(body, NEW_SUBMISSIONS_KIND_KEY);
      expect(entry, text).toMatchObject({ inApp: true, email: false });
    });

    it("never shows a visitor who a form tells", async () => {
      const t = await boot(true);
      const { owner, ann } = await people(t);
      const contact = await form(t, "contact", "Contact form", [ann]);

      const asVisitor = await call(
        "GET",
        ["collections", "forms", "entries", contact],
        undefined
      );
      expect(asVisitor.status, await asVisitor.clone().text()).toBe(200);
      expect(await asVisitor.text()).not.toContain("inboxRecipients");

      // The form's editors still read it.
      const asOwner = await call(
        "GET",
        ["collections", "forms", "entries", contact],
        await sessionOf(t, owner)
      );
      expect(asOwner.status, await asOwner.clone().text()).toBe(200);
      expect(await asOwner.text()).toContain(ann);
    });
  }
);

/**
 * The settings entry of `kind` anywhere in the route's answer: the answer
 * groups kinds by where they come from, so it is searched rather than
 * indexed, and an entry is any object naming the kind by `kind` or `key`.
 */
function findKind(value: unknown, kind: string): unknown {
  if (Array.isArray(value)) {
    for (const each of value) {
      const found = findKind(each, kind);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    if (record.kind === kind || record.key === kind) return record;
    for (const each of Object.values(record)) {
      const found = findKind(each, kind);
      if (found !== undefined) return found;
    }
  }
  return undefined;
}
