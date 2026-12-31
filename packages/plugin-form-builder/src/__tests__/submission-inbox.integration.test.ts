/**
 * New submissions in the Inbox of the people a form names, on a real boot:
 * each named person who may read submissions gets one row per form, with the
 * count of its unread submissions; a named person who may not read them, the
 * person who submitted and a form naming no one get nothing; a submission
 * stored as spam, or one whose write rolls back, records nothing. A signed-in
 * person sending one through the public route or a page's form block is not
 * told of it, whatever a request's body claims. Only someone who may see users
 * is offered people, or may change who a form tells. Each person's Inbox is
 * read through core's own route, with their own session.
 */

// Set before the harness boots: core's routes verify the session with it.
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { definePlugin } from "@nextlyhq/plugin-sdk";
import type { FormProvider } from "@nextlyhq/plugin-sdk/blocks";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { ServiceContainer } from "nextly";
import { buildClaims, signAccessToken } from "nextly/auth";
import { createDynamicHandlers } from "nextly/runtime";
import { afterEach, describe, expect, it } from "vitest";

import { FORMS_PROVIDER_ID } from "../form-provider/provider";
import {
  NEW_SUBMISSIONS_KIND_KEY,
  SUBMITTED_BY_CONTEXT,
} from "../notices/submission-inbox";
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

/** The form providers the stand-in page builder was given, this boot. */
const registered: FormProvider[] = [];

/** A page builder offering only its `forms` service, as the real one does. */
const pageBuilderStandIn = definePlugin({
  name: "@nextlyhq/plugin-page-builder",
  version: "1.0.0",
  nextly: ">=0.0.0",
  contributes: {
    services: {
      forms: () => ({
        register: (provider: FormProvider) => {
          registered.push(provider);
        },
      }),
    },
  },
} as never);

let current: TestNextly | undefined;
afterEach(async () => {
  refuse.next = false;
  refuse.refused = 0;
  registered.length = 0;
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
    async function boot(
      seedPublic = false,
      withPageBuilder = false,
      rename?: Record<string, string>,
      options?: Parameters<typeof formBuilder>[0]
    ) {
      const fb = formBuilder(options);
      const renamed = rename ? fb.plugin.rename?.(rename) : fb.plugin;
      if (renamed === undefined) throw new Error("the plugin can't be renamed");
      current = await createTestNextly({
        dialect,
        plugins: [
          ...(withPageBuilder ? [pageBuilderStandIn] : []),
          renamed,
          // Its hook names the declared submissions collection, so it stays
          // out of a boot that renames it.
          ...(rename ? [] : [refuser]),
        ],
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

    /**
     * The system permissions, such as `read-users`, which a real boot seeds
     * and the harness does not.
     */
    async function seedSystemPermissions(t: TestNextly): Promise<void> {
      const seeder = t.getService("permissionSeedService") as unknown as {
        seedSystemPermissions: () => Promise<unknown>;
      };
      await seeder.seedSystemPermissions();
    }

    /**
     * Give the site owner's super-admin role every permission the site has
     * seeded, the plugin's collections' included, as production does: the
     * onboarding seed (`seedSuperAdmin`) creates the role holding every
     * permission, and each one seeded later is added to it
     * (`assignNewPermissionsToSuperAdmin`). The harness makes the first
     * account a super-admin whose role holds none, and the form's field rules
     * decide by permission, never by a role's name.
     */
    async function ownerHoldsEveryPermission(t: TestNextly): Promise<void> {
      await seedSystemPermissions(t);
      const seeder = t.getService("permissionSeedService") as unknown as {
        assignNewPermissionsToSuperAdmin: (ids: string[]) => Promise<void>;
      };
      const rows = await t.adapter.select<{ id: unknown }>("permissions");
      await seeder.assignNewPermissionsToSuperAdmin(
        rows.map(row => String(row.id))
      );
    }

    /** How many roles `grant` has made, numbering the next. */
    let roles = 0;

    /** Gives `userId` a role holding exactly the permissions named. */
    async function grant(t: TestNextly, userId: string, slugs: string[]) {
      // Each looked up by its action and resource, since one page of every
      // permission need not reach the system ones such as `read-users`.
      const ids = await Promise.all(
        slugs.map(async slug => {
          const cut = slug.indexOf("-");
          const permissions = await t.nextly.permissions.find({
            action: slug.slice(0, cut),
            resource: slug.slice(cut + 1),
            limit: 10,
          });
          const found = permissions.items.find(item => item.slug === slug);
          if (found === undefined) throw new Error(`${slug} is not seeded`);
          return found.id;
        })
      );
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
      tell: string[],
      collection = "forms"
    ): Promise<string> {
      const created = await t.nextly.create({
        collection,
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
      method: "GET" | "POST" | "PATCH",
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

    /** The plugin's own admin route at `path`, with a session. */
    async function pluginGet(
      path: string,
      cookie: string,
      query: string
    ): Promise<Response> {
      const segments = ["plugins", "@nextlyhq/plugin-form-builder", path];
      return createDynamicHandlers().GET(
        new Request(
          `http://localhost/admin/api/${segments.join("/")}?${query}`,
          { headers: { origin: "http://localhost", cookie } }
        ),
        { params: Promise.resolve({ params: segments }) }
      );
    }

    /** A post to the public form route, signed in or as a visitor. */
    async function publicSubmit(
      slug: string,
      cookie: string | undefined,
      body: Record<string, unknown>
    ): Promise<void> {
      const response = await call(
        "POST",
        ["forms", slug, "submit"],
        cookie,
        body
      );
      expect(response.status, await response.clone().text()).toBe(201);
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
          link: `/admin/collections/${SUBMISSIONS}?form=${encodeURIComponent(contact)}`,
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
      await ownerHoldsEveryPermission(t);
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

    it("does not tell a signed-in person who submits through the public form", async () => {
      const t = await boot(true);
      const { ann, ben } = await people(t);
      await form(t, "contact", "Contact form", [ann, ben]);
      // Ann is signed in, but the public route still sends it as a visitor.
      await publicSubmit("contact", await sessionOf(t, ann), {
        data: { message: "From Ann" },
      });
      expect(await inboxOf(t, ann)).toEqual([]);
      expect((await inboxOf(t, ben)).map(row => row.title)).toEqual([
        "New submission on Contact form",
      ]);
    });

    it("tells everyone named of a visitor's submission, whatever its body claims", async () => {
      const t = await boot(true);
      const { ann, ben } = await people(t);
      await form(t, "contact", "Contact form", [ann, ben]);
      // Who sent it is read from the session alone: a body naming Ann, in
      // every place it could, changes nothing.
      await publicSubmit("contact", undefined, {
        data: { message: "Hello", submittedBy: ann },
        submittedBy: ann,
        context: { [SUBMITTED_BY_CONTEXT]: ann },
      });
      expect(await inboxOf(t, ann)).toHaveLength(1);
      expect(await inboxOf(t, ben)).toHaveLength(1);
    });

    it("starts with its submissions collection renamed, telling only who may read it", async () => {
      // A host renaming the collection renames its permissions too, so the
      // kind is addressed to `read-leads`, which startup checks it against.
      const t = await boot(false, false, { "form-submissions": "leads" });
      const ann = await person(t, "ann");
      const cal = await person(t, "cal");
      await grant(t, ann, ["read-leads", "read-forms"]);
      // May read forms, but not the renamed submissions.
      await grant(t, cal, ["read-forms"]);
      const contact = await form(t, "contact", "Contact form", [ann, cal]);
      await t.nextly.create({
        collection: "leads",
        data: {
          form: contact,
          data: { message: "Hello" },
          status: "new",
          submittedAt: new Date(),
        },
      });
      expect((await inboxOf(t, ann)).map(row => row.title)).toEqual([
        "New submission on Contact form",
      ]);
      expect(await inboxOf(t, cal)).toEqual([]);
    });

    it("takes a signed-in person's post from another site as a visitor's, recording no forged write", async () => {
      const t = await boot(true);
      const { ann } = await people(t);
      await form(t, "contact", "Contact form", [ann]);
      const cookie = await sessionOf(t, ann);
      // A form embedded on another site, and a post naming no origin at all,
      // both carrying Ann's session cookie as a browser would.
      for (const origin of ["https://elsewhere.example", undefined]) {
        const response = await createDynamicHandlers().POST(
          new Request("http://localhost/api/forms/contact/submit", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              cookie,
              ...(origin === undefined ? {} : { origin }),
            },
            body: JSON.stringify({ data: { message: "Hello" } }),
          }),
          {
            params: Promise.resolve({ params: ["forms", "contact", "submit"] }),
          }
        );
        expect(response.status, await response.clone().text()).toBe(201);
      }
      // Both are a visitor's, so Ann is told of both.
      expect((await inboxOf(t, ann)).map(row => row.title)).toEqual([
        "2 new submissions on Contact form",
      ]);
      // Her session was never read, so nothing was refused as a forged write.
      const audit = await t.adapter.select<{ kind: string }>("audit_log");
      expect(audit.filter(row => row.kind === "csrf-failed")).toEqual([]);
    });

    it("refuses a list longer than a form may name, whoever writes it", async () => {
      const t = await boot();
      const { ann } = await people(t);
      await seedSystemPermissions(t);
      const eve = await person(t, "eve");
      await grant(t, eve, ["read-forms", "update-forms", "read-users"]);
      const contact = await form(t, "contact", "Contact form", [ann]);
      const entry = ["collections", "forms", "entries", contact];
      const cookie = await sessionOf(t, eve);
      const ids = (count: number) =>
        Array.from({ length: count }, (_, n) => `user-${n}`);

      async function saveNaming(tell: string[]): Promise<Response> {
        const read = await call("GET", entry, cookie);
        const stored = (await read.json()) as {
          _rev?: unknown;
          settings?: Record<string, unknown>;
        };
        return call("PATCH", entry, cookie, {
          settings: { ...stored.settings, inboxRecipients: tell },
          _rev: stored._rev,
        });
      }

      const tooMany = await saveNaming(ids(26));
      expect(tooMany.status).toBe(400);
      expect(await tooMany.text()).toContain("Tell at most 25 people.");
      const most = await saveNaming(ids(25));
      expect(most.status, await most.clone().text()).toBe(200);
    });

    it("does not tell a signed-in person who submits through a page's form block", async () => {
      const t = await boot(true, true);
      const { ann, ben } = await people(t);
      const contact = await form(t, "contact", "Contact form", [ann, ben]);
      const provider = registered.find(each => each.id === FORMS_PROVIDER_ID);
      if (provider === undefined) throw new Error("no provider registered");
      const post = (cookie?: string) => ({
        answers: new Map([["message", ["Hello"]]]),
        request: new Request(
          "http://localhost/admin/api/plugins/x/forms/send",
          {
            method: "POST",
            headers: {
              origin: "http://localhost",
              ...(cookie === undefined ? {} : { cookie }),
            },
          }
        ),
      });
      expect(
        await provider.accept(contact, post(await sessionOf(t, ann)))
      ).toMatchObject({ kind: "sent" });
      expect(await inboxOf(t, ann)).toEqual([]);
      expect(await inboxOf(t, ben)).toHaveLength(1);
      // A visitor's post through the same block still tells Ann.
      expect(await provider.accept(contact, post())).toMatchObject({
        kind: "sent",
      });
      expect(await inboxOf(t, ann)).toHaveLength(1);
    });

    it("offers people only to someone who may see users", async () => {
      const t = await boot();
      const { ann } = await people(t);
      await seedSystemPermissions(t);
      const dee = await person(t, "dee");
      const eve = await person(t, "eve");
      await grant(t, dee, ["read-forms", "update-forms"]);
      await grant(t, eve, ["read-forms", "update-forms", "read-users"]);

      const refused = await pluginGet(
        "inbox-people",
        await sessionOf(t, dee),
        "q=ann"
      );
      expect(refused.status, await refused.clone().text()).toBe(403);

      const answered = await pluginGet(
        "inbox-people",
        await sessionOf(t, eve),
        "q=ann"
      );
      expect(answered.status, await answered.clone().text()).toBe(200);
      const body = (await answered.json()) as { items: { id: string }[] };
      expect(body.items.map(item => item.id)).toContain(ann);
    });

    it("lets only someone who may see users change who a form tells", async () => {
      const t = await boot();
      const { ann, ben } = await people(t);
      await seedSystemPermissions(t);
      const dee = await person(t, "dee");
      const eve = await person(t, "eve");
      await grant(t, dee, ["read-forms", "update-forms"]);
      await grant(t, eve, ["read-forms", "update-forms", "read-users"]);
      const contact = await form(t, "contact", "Contact form", [ann]);
      const entry = ["collections", "forms", "entries", contact];

      /** Save the form as `who`, naming `tell` and renaming it `name`. */
      async function save(who: string, tell: string[], name: string) {
        const cookie = await sessionOf(t, who);
        const read = await call("GET", entry, cookie);
        expect(read.status, await read.clone().text()).toBe(200);
        const stored = (await read.json()) as {
          _rev?: unknown;
          settings?: Record<string, unknown>;
        };
        const saved = await call("PATCH", entry, cookie, {
          name,
          settings: { ...stored.settings, inboxRecipients: tell },
          _rev: stored._rev,
        });
        expect(saved.status, await saved.clone().text()).toBe(200);
      }
      /** The form as stored, read by someone who may see the list. */
      async function stored() {
        const read = await call("GET", entry, await sessionOf(t, eve));
        return (await read.json()) as {
          name: string;
          settings: { inboxRecipients?: string[] };
        };
      }

      // Dee may edit the form but not see users: the rest of her save
      // stands, and the list keeps what was stored.
      await save(dee, [ben], "Contact us");
      expect((await stored()).name).toBe("Contact us");
      expect((await stored()).settings.inboxRecipients).toEqual([ann]);

      await save(eve, [ben], "Contact us");
      expect((await stored()).settings.inboxRecipients).toEqual([ben]);
    });

    it("tells only the named people the host's read rule lets read submissions, now as well as then", async () => {
      // The host narrows who reads submissions with a rule of its own: Ben
      // holds the permission, but the rule refuses him once it is switched on.
      // By his id, since that is all of the user a collection rule is given
      // (core's rule context names the user as `{ id }`, without an email).
      let refused: string | undefined;
      const t = await boot(false, false, undefined, {
        formSubmissionOverrides: {
          access: {
            read: ({ permissions, user }) =>
              permissions.includes(`read-${SUBMISSIONS}`) &&
              (refused === undefined || user?.id !== refused),
          },
        },
      });
      const { ann, ben } = await people(t);
      const contact = await form(t, "contact", "Contact form", [ann, ben]);
      await submit(t, contact);
      expect(await inboxOf(t, ben)).toHaveLength(1);

      // Refused now: the item he already has is no longer shown to him, and a
      // new submission tells him nothing, while Ann still hears of both.
      refused = ben;
      await submit(t, contact);
      expect(await inboxOf(t, ben)).toEqual([]);
      expect((await inboxOf(t, ann)).map(row => row.title)).toEqual([
        "2 new submissions on Contact form",
      ]);

      // Allowed again, he sees the one item he was told of: the submission
      // stored while he was refused recorded nothing for him, rather than
      // being recorded and only hidden.
      refused = undefined;
      // One, in the singular: two would read "2 new submissions".
      expect((await inboxOf(t, ben)).map(row => row.title)).toEqual([
        "New submission on Contact form",
      ]);
    });

    it("tells someone a read rule narrows only of the submissions it lets them read", async () => {
      // The host narrows Ben to submissions of one status, while it does: its
      // rule answers a filter for him rather than a yes or a no.
      let narrowed: { id: string; status: string } | undefined;
      const t = await boot(false, false, undefined, {
        formSubmissionOverrides: {
          access: {
            read: ({ permissions, user }) => {
              if (!permissions.includes(`read-${SUBMISSIONS}`)) return false;
              return narrowed !== undefined && user?.id === narrowed.id
                ? { status: { equals: narrowed.status } }
                : true;
            },
          },
        },
      });
      const { ann, ben } = await people(t);
      narrowed = { id: ben, status: "archived" };
      const contact = await form(t, "contact", "Contact form", [ann, ben]);
      // A new one, which Ben may not read, and an archived one, which he may.
      await submit(t, contact);
      await submit(t, contact, "archived");
      expect((await inboxOf(t, ben)).map(row => row.title)).toEqual([
        "New submission on Contact form",
      ]);
      expect((await inboxOf(t, ann)).map(row => row.title)).toEqual([
        "2 new submissions on Contact form",
      ]);

      // Narrowed to another status, he may no longer read the one he was
      // told of: the item stays, saying nothing of the form, with no link.
      narrowed = { id: ben, status: "read" };
      const rows = await inboxOf(t, ben);
      expect(rows.map(row => row.title)).toEqual([
        "This notice can no longer be shown.",
      ]);
      expect(rows[0]?.subject.link).toBeNull();
    });

    it("judges each named person as themselves when an API key stores the submission", async () => {
      const t = await boot();
      const { owner, ann, ben } = await people(t);
      const contact = await form(t, "contact", "Contact form", [ann, ben]);
      // A headless site's key, which may create submissions and nothing else.
      const permissions = await t.nextly.permissions.find({
        action: "create",
        resource: SUBMISSIONS,
        limit: 10,
      });
      const createOnly = permissions.items.find(
        item => item.slug === `create-${SUBMISSIONS}`
      );
      if (createOnly === undefined) throw new Error("no create permission");
      const role = await t.nextly.roles.create({
        data: {
          name: "Submitter key",
          slug: "submitter-key",
          permissionIds: [createOnly.id],
        },
      });
      const keys = t.getService("apiKeyService") as unknown as {
        createApiKey: (
          userId: string,
          input: {
            name: string;
            tokenType: string;
            roleId?: string;
            expiresIn: string;
          }
        ) => Promise<{ key: string }>;
      };
      const { key } = await keys.createApiKey(owner, {
        name: "headless submissions",
        tokenType: "role-based",
        roleId: role.item.id,
        expiresIn: "unlimited",
      });
      const path = ["collections", SUBMISSIONS, "entries"];
      const created = await createDynamicHandlers().POST(
        new Request(`http://localhost/api/${path.join("/")}`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${key}`,
          },
          body: JSON.stringify({
            form: contact,
            data: { message: "Hello" },
            status: "new",
          }),
        }),
        { params: Promise.resolve({ params: path }) }
      );
      expect(created.status, await created.clone().text()).toBeLessThan(300);
      // The key may not read submissions, but Ann and Ben may: they are told.
      expect(await inboxOf(t, ann)).toHaveLength(1);
      expect(await inboxOf(t, ben)).toHaveLength(1);
    });

    it("keeps who a renamed forms collection tells when its editors read and save it", async () => {
      const t = await boot(false, false, { forms: "contact-forms" });
      await seedSystemPermissions(t);
      const ann = await person(t, "ann");
      const eve = await person(t, "eve");
      await grant(t, eve, [
        "read-contact-forms",
        "update-contact-forms",
        "read-users",
      ]);
      const contact = await form(
        t,
        "contact",
        "Contact form",
        [ann],
        "contact-forms"
      );
      const entry = ["collections", "contact-forms", "entries", contact];
      const cookie = await sessionOf(t, eve);

      // The renamed collection's editor reads the list, as the form editor
      // does before saving it.
      const read = await call("GET", entry, cookie);
      expect(read.status, await read.clone().text()).toBe(200);
      const shown = (await read.json()) as {
        _rev?: unknown;
        settings?: { inboxRecipients?: string[] };
      };
      expect(shown.settings?.inboxRecipients).toEqual([ann]);

      // Saving the rest of the form sends back what was read, and keeps it.
      const saved = await call("PATCH", entry, cookie, {
        name: "Contact us",
        settings: {
          ...shown.settings,
          inboxRecipients: shown.settings?.inboxRecipients ?? [],
        },
        _rev: shown._rev,
      });
      expect(saved.status, await saved.clone().text()).toBe(200);
      const after = await t.nextly.findByID({
        collection: "contact-forms",
        id: contact,
      });
      expect(
        (after?.settings as { inboxRecipients?: string[] } | undefined)
          ?.inboxRecipients
      ).toEqual([ann]);
    });

    it("lets a super-admin read and change who a renamed forms collection tells", async () => {
      const t = await boot(false, false, { forms: "contact-forms" });
      // The first account is the site's owner, a super-admin holding no role
      // of the test's own: only what the super-admin role was given.
      const owner = await person(t, "owner");
      const ann = await person(t, "ann");
      await ownerHoldsEveryPermission(t);
      // Among them the renamed collection's own, not the declared one's.
      const held = await t.nextly.permissions.find({
        action: "update",
        resource: "contact-forms",
        limit: 10,
      });
      expect(held.items.map(item => item.slug)).toContain(
        "update-contact-forms"
      );
      const contact = await form(
        t,
        "contact",
        "Contact form",
        [ann],
        "contact-forms"
      );
      const entry = ["collections", "contact-forms", "entries", contact];
      const cookie = await sessionOf(t, owner);

      const read = await call("GET", entry, cookie);
      expect(read.status, await read.clone().text()).toBe(200);
      const shown = (await read.json()) as {
        _rev?: unknown;
        settings?: { inboxRecipients?: string[] };
      };
      expect(shown.settings?.inboxRecipients).toEqual([ann]);

      const saved = await call("PATCH", entry, cookie, {
        settings: { ...shown.settings, inboxRecipients: [owner, ann] },
        _rev: shown._rev,
      });
      expect(saved.status, await saved.clone().text()).toBe(200);
      const after = await t.nextly.findByID({
        collection: "contact-forms",
        id: contact,
      });
      expect(
        (after?.settings as { inboxRecipients?: string[] } | undefined)
          ?.inboxRecipients
      ).toEqual([owner, ann]);
    });

    it("keeps who a form tells when someone who may not see users saves no settings", async () => {
      const t = await boot();
      const { ann } = await people(t);
      await seedSystemPermissions(t);
      const dee = await person(t, "dee");
      const eve = await person(t, "eve");
      await grant(t, dee, ["read-forms", "update-forms"]);
      await grant(t, eve, ["read-forms", "update-forms", "read-users"]);
      const contact = await form(t, "contact", "Contact form", [ann]);
      const entry = ["collections", "forms", "entries", contact];

      /** Save the form as `who` with no settings at all. */
      async function saveNoSettings(who: string) {
        const cookie = await sessionOf(t, who);
        const read = await call("GET", entry, cookie);
        const stored = (await read.json()) as { _rev?: unknown };
        const saved = await call("PATCH", entry, cookie, {
          settings: null,
          _rev: stored._rev,
        });
        expect(saved.status, await saved.clone().text()).toBe(200);
      }
      /** Who the stored form tells. */
      async function told(): Promise<unknown> {
        const stored = await t.nextly.findByID({
          collection: "forms",
          id: contact,
        });
        return (stored?.settings as { inboxRecipients?: unknown } | null)
          ?.inboxRecipients;
      }

      // Dee may not see users, so her empty settings leave the list as stored.
      await saveNoSettings(dee);
      expect(await told()).toEqual([ann]);

      // Eve may, so the same save clears it, as she chose.
      await saveNoSettings(eve);
      expect(await told()).toBeUndefined();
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
