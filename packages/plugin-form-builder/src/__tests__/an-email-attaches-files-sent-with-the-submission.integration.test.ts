/**
 * An email attaches a file only where it was uploaded with that submission, in a file field its form
 * has now: a new submission's notifications, and Resend, over the routes a visitor and the people of
 * the site use. The files a visitor uploads go with their submission's emails, one or several, to
 * each notification that attaches them. A file the site's own `beforeEmail` filter adds goes too.
 */

// Read once, when the harness validates its environment; sessions are signed with it.
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import {
  defineEmailProvider,
  definePlugin,
  type PluginContext,
} from "@nextlyhq/plugin-sdk";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { runJobsPass } from "nextly";
import { buildClaims, signAccessToken } from "nextly/auth";
import { createDynamicHandlers } from "nextly/runtime";
import { afterEach, describe, expect, it } from "vitest";

import { FORM_UPLOADS_SLUG } from "../collections/uploads";
import {
  FORM_CONFIRMATION_TEMPLATE,
  FORM_SUBMISSION_TEMPLATE,
} from "../emails/starter-messages";
import { submitForm } from "../handlers/submit-form";
import { formBuilder } from "../plugin";
import type { FormEmailNotification } from "../types";

const ORIGIN = "http://localhost";
const PLUGIN = "@nextlyhq/plugin-form-builder";
const DAY_MS = 24 * 60 * 60 * 1000;

type Doc = Record<string, unknown>;

/** Each email as the provider was asked to send it: to whom, and the text of each file. */
const sent: Array<{ to: string; files: string[] }> = [];

/** A provider that keeps what it was asked to send. */
const mailer = definePlugin({
  name: "@test/keeping-mailer",
  version: "1.0.0",
  nextly: ">=0.0.0",
  contributes: {
    emailProviders: [
      defineEmailProvider<{ apiKey: string }>({
        type: "keeping-mailer",
        label: "Keeping mailer",
        configFields: [
          {
            name: "apiKey",
            label: "API Key",
            kind: "password",
            required: true,
            secret: true,
          },
        ],
        parseConfig: (input: unknown) => {
          const { apiKey } = input as { apiKey?: unknown };
          return { apiKey: typeof apiKey === "string" ? apiKey : "" };
        },
        createAdapter: () => ({
          send: async (opts: {
            to: string | string[];
            attachments?: Array<{ content: Buffer }>;
          }) => {
            sent.push({
              to: [opts.to].flat().join(","),
              files: (opts.attachments ?? []).map(({ content }) =>
                Buffer.from(content).toString("latin1").split("\n")[1]!.slice(1)
              ),
            });
            return { success: true, messageId: `kept-${sent.length}` };
          },
        }),
      }),
    ],
  },
} as never);

let current: TestNextly | undefined;
/** What the site's own plugin was handed, to call the form builder with. */
let own: PluginContext | undefined;
/** What the site's own filter does with the emails. */
let filter = (emails: FormEmailNotification[]) => emails;
/** A fresh visitor address per boot, so no rate window carries over. */
let visitor = 10;

afterEach(async () => {
  sent.length = 0;
  filter = emails => emails;
  own = undefined;
  const instance = current;
  current = undefined;
  await instance?.destroy();
});

/** The part of the email template service a boot seeds owners' templates with. */
interface TemplateOwners {
  configureOwnership(input: {
    plugins: Array<{ name: string; templates: readonly unknown[] }>;
  }): void;
  ensureBuiltInTemplates(): Promise<void>;
}

const EMAIL = { type: "email", name: "email", label: "Email" };
const CV = {
  type: "file",
  name: "cv",
  label: "CV",
  accept: "application/pdf",
  attachToEmail: true,
};
const PAPERS = {
  type: "file",
  name: "papers",
  label: "Papers",
  accept: "application/pdf",
  multiple: true,
};
/** Both notifications attach these fields, whatever kind of field each is on the form. */
const NOTIFICATIONS = [
  {
    id: "team",
    name: "Team",
    enabled: true,
    recipientType: "static",
    to: "team@example.com",
    cc: [],
    bcc: [],
    templateSlug: FORM_SUBMISSION_TEMPLATE,
    attachFields: ["cv", "papers"],
  },
  {
    id: "visitor",
    name: "Visitor",
    enabled: true,
    recipientType: "field",
    to: "{{email}}",
    cc: [],
    bcc: [],
    templateSlug: FORM_CONFIRMATION_TEMPLATE,
    attachFields: ["cv"],
  },
];

async function boot(dialect: TestDialect) {
  const fb = formBuilder({
    spamProtection: { honeypot: true, recaptcha: { enabled: false } },
    beforeEmail: ({ emails }) => filter(emails),
  });
  current = await createTestNextly({
    dialect,
    plugins: [
      fb.plugin,
      mailer,
      definePlugin({
        name: "@test/site",
        version: "1.0.0",
        nextly: ">=0.0.0",
        init: ctx => {
          own = ctx;
        },
      }),
    ],
    seedPublic: true,
    security: { trustProxy: true },
  });
  const t = current;
  const owners = t.getService(
    "emailTemplateService"
  ) as unknown as TemplateOwners;
  owners.configureOwnership({
    plugins: [
      {
        name: fb.plugin.name,
        templates: fb.plugin.contributes?.emailTemplates ?? [],
      },
    ],
  });
  await owners.ensureBuiltInTemplates();
  await t.nextly.emailProviders.create({
    data: {
      name: "Keeping",
      type: "keeping-mailer",
      fromEmail: "from@example.com",
      configuration: { apiKey: "throwaway-test-key" },
      isDefault: true,
    },
  } as never);
  // The instance's first user is its super-admin.
  const owner = await t.nextly.users.create({
    email: "owner@example.com",
    password: "Password123!",
    data: { name: "Owner", isActive: true },
  });
  const token = await signAccessToken(
    buildClaims({
      userId: owner.item.id,
      email: "owner@example.com",
      name: "Owner",
      image: null,
      roleIds: [],
      sessionEpoch: 0,
    }),
    process.env.NEXTLY_SECRET ?? ""
  );
  const cookie = `nextly_session=${token}`;
  const ip = `203.0.113.${visitor++}`;

  const form = async (slug: string, fields: unknown[]) =>
    String(
      (
        await t.nextly.create({
          collection: "forms",
          data: {
            name: slug,
            slug,
            status: "published",
            fields,
            notifications: NOTIFICATIONS,
            settings: { honeypotEnabled: true },
          },
        })
      ).item.id
    );

  /** A request to `/api/<path>`: a visitor's, or the owner's where `signedIn`. */
  const call = async (
    method: "GET" | "POST" | "PATCH",
    path: string[],
    { body, signedIn = false }: { body?: unknown; signedIn?: boolean } = {}
  ) => {
    const upload = body instanceof FormData;
    const response = await createDynamicHandlers()[method](
      new Request(`${ORIGIN}/api/${path.join("/")}`, {
        method,
        headers: {
          origin: ORIGIN,
          "x-forwarded-for": ip,
          ...(signedIn ? { cookie } : {}),
          ...(upload || body === undefined
            ? {}
            : { "content-type": "application/json" }),
        },
        ...(body === undefined
          ? {}
          : { body: upload ? body : JSON.stringify(body) }),
      }),
      { params: Promise.resolve({ params: path }) }
    );
    return { status: response.status, body: (await response.json()) as Doc };
  };

  /** A visitor's upload of a PDF saying `says`, its id. */
  const upload = async (slug: string, field: string, says: string) => {
    const body = new FormData();
    body.append("field", field);
    const bytes = Buffer.from(`%PDF-1.4\n%${says}\n%%EOF\n`, "ascii");
    body.append(
      "file",
      new File([new Uint8Array(bytes)], `${says}.pdf`, {
        type: "application/pdf",
      })
    );
    const answer = await call("POST", ["forms", slug, "upload"], { body });
    expect(answer.status).toBe(201);
    return String(answer.body.fileId);
  };

  /** A visitor's submission, and the emails it sent. */
  const submit = async (slug: string, data: Doc) => {
    sent.length = 0;
    const answer = await call("POST", ["forms", slug, "submit"], {
      body: { data },
    });
    return { ...answer, emails: await delivered() };
  };

  /** The emails sent since the last look, by recipient. */
  const delivered = async () => {
    await runJobsPass(
      t.adapter as never,
      t.getService("jobRegistry" as never),
      { now: () => new Date(Date.now() + 2 * 60 * 60_000) }
    );
    return Object.fromEntries(
      sent.splice(0).map(({ to, files }) => [to, files.sort()])
    );
  };

  /** The submission that names `email`. */
  const submissionOf = async (email: string) => {
    const { items } = await t.nextly.find({
      collection: "form-submissions",
      limit: 100,
    });
    const found = (items as unknown as Doc[]).find(item =>
      JSON.stringify(item.data).includes(email)
    );
    return found as Doc & { id: string };
  };

  /** Resend a notification, as the owner does on the submission's page: what it sent. */
  const resend = async (id: string, notification = "visitor") => {
    sent.length = 0;
    const { body } = await call(
      "GET",
      ["plugins", PLUGIN, "submissions", id, "sends"],
      { signedIn: true }
    );
    const group = (body.items as Doc[]).find(
      item => item.notification === notification
    );
    // Whoever has it already is ticked, to have it again.
    const tick = ((group?.addressable ?? []) as Doc[])
      .filter(({ reached }) => reached === true)
      .map(({ digest }) => digest);
    const answer = await call(
      "POST",
      ["plugins", PLUGIN, "submissions", id, "resend"],
      { body: { notification, tick }, signedIn: true }
    );
    expect([answer.status, answer.body]).toEqual([201, answer.body]);
    return delivered();
  };

  /** Mark a submission Not spam, as the owner does. */
  const notSpam = async (id: string) => {
    const answer = await call(
      "PATCH",
      ["collections", "form-submissions", "entries", id],
      {
        body: { status: "new", spamReason: null, _overwrite: true },
        signedIn: true,
      }
    );
    expect(answer.status).toBe(200);
  };

  /** The ids of the files the submission's page lists. */
  const filesOn = async (id: string) => {
    const { body } = await call(
      "GET",
      ["plugins", PLUGIN, "submissions", id, "files"],
      { signedIn: true }
    );
    return (body.items as Doc[]).map(item => item.id);
  };

  const records = async () =>
    (await t.nextly.find({ collection: FORM_UPLOADS_SLUG, limit: 100 }))
      .items as unknown as Array<Doc & { id: string }>;

  const applyId = await form("apply", [EMAIL, CV, PAPERS]);
  /** Somebody's submission to `apply` with their CV: the file's id and the submission's. */
  const somebodys = async () => {
    const file = await upload("apply", "cv", "somebody's");
    const { status, emails } = await submit("apply", {
      email: "somebody@example.com",
      cv: file,
    });
    expect(status).toBe(201);
    expect(emails).toEqual({
      "team@example.com": ["somebody's"],
      "somebody@example.com": ["somebody's"],
    });
    return { file, id: (await submissionOf("somebody@example.com")).id };
  };

  /** The same answers handed over by the site's own code, with no request. */
  const handedOver = {
    submitForm: (data: Doc) =>
      submitForm({ formSlug: "apply", data }, {
        pluginContext: own!,
        pluginConfig: fb.config,
      } as never),
    "nextly.forms.submit": (data: Doc) =>
      t.nextly.forms.submit({ form: "apply", data }),
  };

  return {
    t,
    form,
    handedOver,
    applyId,
    upload,
    submit,
    submissionOf,
    resend,
    notSpam,
    filesOn,
    records,
    delivered,
    somebodys,
  };
}

/** An item of the site's own library, and its id. */
async function libraryItem(t: TestNextly): Promise<string> {
  const data = Buffer.from("%PDF-1.4\n%the site's\n%%EOF\n", "ascii");
  const uploaded = (await t.nextly.media.upload({
    file: {
      data,
      name: "site.pdf",
      mimetype: "application/pdf",
      size: data.length,
    },
  } as never)) as unknown as { id?: string; item?: { id: string } };
  return String(uploaded.item?.id ?? uploaded.id);
}

describe.each(getConfiguredTestDialects())(
  "the files an email attaches (integration, %s)",
  dialect => {
    it("are those uploaded with the submission, one and several, for each notification that attaches them", async () => {
      const { upload, submit, submissionOf, resend } = await boot(dialect);
      const cv = await upload("apply", "cv", "cv");
      const papers = [
        await upload("apply", "papers", "one"),
        await upload("apply", "papers", "two"),
      ];

      const { status, emails } = await submit("apply", {
        email: "ada@example.com",
        cv,
        papers,
      });

      expect(status).toBe(201);
      expect(emails).toEqual({
        "team@example.com": ["cv", "one", "two"],
        "ada@example.com": ["cv"],
      });
      const { id } = await submissionOf("ada@example.com");
      expect(await resend(id, "team")).toEqual({
        "team@example.com": ["cv", "one", "two"],
      });
      expect(await resend(id)).toEqual({ "ada@example.com": ["cv"] });
    }, 60_000);

    it("are those uploaded within the second the submission was stored in, and none two records of one second name", async () => {
      const { t, applyId, upload, submit, submissionOf, resend, records } =
        await boot(dialect);
      // As a server that stores whole seconds keeps them.
      const second = new Date(Math.floor(Date.now() / 1000) * 1000);
      const madeThen = (table: string, id: string) =>
        t.adapter.update(table, { created_at: second }, {
          and: [{ column: "id", op: "=", value: id }],
        } as never);
      const cv = await upload("apply", "cv", "cv");
      const [record] = await records();
      await madeThen("dc_form_files", cv);
      await madeThen("dc_form_uploads", record!.id);

      const { emails } = await submit("apply", {
        email: "ada@example.com",
        cv,
      });

      expect(emails).toEqual({
        "team@example.com": ["cv"],
        "ada@example.com": ["cv"],
      });
      const { id } = await submissionOf("ada@example.com");
      await madeThen("dc_form_submissions", id);
      expect(await resend(id)).toEqual({ "ada@example.com": ["cv"] });

      // The site's own code stores another that names it, in the same second.
      await t.nextly.create({
        collection: "form-submissions",
        data: {
          form: applyId,
          data: { email: "eve@example.com", cv },
          status: "new",
          submittedAt: second,
        },
      });
      const { id: other } = await submissionOf("eve@example.com");
      const shared = (await records()).find(row => row.submission === other);
      await madeThen("dc_form_uploads", shared!.id);
      expect(await resend(id)).toEqual({ "ada@example.com": [] });
      expect(await resend(other)).toEqual({ "eve@example.com": [] });
    }, 60_000);

    it("are none for a listed field that is a text field of the form", async () => {
      const { t, form, submit, submissionOf, resend, somebodys } =
        await boot(dialect);
      const { file } = await somebodys();
      const item = await libraryItem(t);
      await form("link", [EMAIL, { type: "text", name: "cv", label: "CV" }]);

      for (const [email, cv] of [
        ["ada@example.com", file],
        ["eve@example.com", item],
      ] as const) {
        const { status, emails } = await submit("link", { email, cv });

        expect(status).toBe(201);
        expect(emails).toEqual({ "team@example.com": [], [email]: [] });
        const { id } = await submissionOf(email);
        expect(await resend(id)).toEqual({ [email]: [] });
      }
    }, 60_000);

    it("are none another submission holds, once one kept as spam is marked Not spam", async () => {
      const {
        t,
        submit,
        submissionOf,
        resend,
        notSpam,
        filesOn,
        records,
        somebodys,
      } = await boot(dialect);
      const { file, id: theirs } = await somebodys();
      const item = await libraryItem(t);
      const before = (await records()).length;

      for (const [email, cv] of [
        ["ada@example.com", file],
        ["eve@example.com", item],
      ] as const) {
        const { emails } = await submit("apply", { email, cv, website: "x" });
        expect(emails).toEqual({});
        const { id, status } = await submissionOf(email);
        expect(status).toBe("spam");
        await notSpam(id);

        expect(await resend(id)).toEqual({ [email]: [] });
        expect(await filesOn(id)).toEqual([]);
      }

      // It holds nothing of theirs, and theirs is as it was.
      expect(await records()).toHaveLength(before);
      expect(await filesOn(theirs)).toEqual([file]);
      expect(await resend(theirs)).toEqual({
        "somebody@example.com": ["somebody's"],
      });
    }, 60_000);

    it("are none where the record of another submission's file is one stored earlier", async () => {
      const {
        t,
        applyId,
        submit,
        submissionOf,
        resend,
        notSpam,
        records,
        somebodys,
      } = await boot(dialect);
      const { file, id: theirs } = await somebodys();
      await submit("apply", {
        email: "ada@example.com",
        cv: file,
        website: "x",
      });
      const { id } = await submissionOf("ada@example.com");
      // As a submission kept as spam was once recorded beside the one that holds the file.
      const earlier =
        (await records()).find(row => row.submission === id) ??
        (
          await t.nextly.create({
            collection: FORM_UPLOADS_SLUG,
            data: { file, form: applyId, field: "cv", submission: id },
          } as never)
        ).item;
      await t.adapter.update(
        "dc_form_uploads",
        { created_at: new Date(Date.now() + DAY_MS) },
        {
          and: [{ column: "id", op: "=", value: String(earlier.id) }],
        } as never
      );
      await notSpam(id);

      expect(await resend(id)).toEqual({ "ada@example.com": [] });
      expect(await resend(theirs)).toEqual({
        "somebody@example.com": ["somebody's"],
      });

      // Nor once theirs is deleted, and this record is the file's only one.
      await t.nextly.delete({ collection: "form-submissions", id: theirs });
      expect(await resend(id)).toEqual({ "ada@example.com": [] });
    }, 60_000);

    it("are a visitor's own, where their submission was kept as spam by mistake", async () => {
      const { upload, submit, submissionOf, resend, notSpam } =
        await boot(dialect);
      const cv = await upload("apply", "cv", "cv");
      await submit("apply", { email: "ada@example.com", cv, website: "x" });
      const { id } = await submissionOf("ada@example.com");
      await notSpam(id);

      expect(await resend(id)).toEqual({ "ada@example.com": ["cv"] });
    }, 60_000);

    it("are those of the file fields the form has now, for a submission sent before it changed", async () => {
      const { t, applyId, resend, filesOn, somebodys } = await boot(dialect);
      const { file, id } = await somebodys();
      const change = (fields: unknown[]) =>
        t.nextly.update({
          collection: "forms",
          id: applyId,
          data: { fields, _overwrite: true },
        } as never);
      const text = { type: "text", name: "name", label: "Name" };

      // Still there, beside another field and under another label.
      await change([text, EMAIL, { ...CV, label: "Your CV" }]);
      expect(await resend(id)).toEqual({
        "somebody@example.com": ["somebody's"],
      });
      // Under another name, taken out, and a text field in its place.
      for (const fields of [
        [EMAIL, { ...CV, name: "resume" }],
        [EMAIL],
        [EMAIL, { ...text, name: "cv" }],
      ]) {
        await change(fields);
        expect(await resend(id)).toEqual({ "somebody@example.com": [] });
      }
      // The submission's page has it all the same.
      expect(await filesOn(id)).toEqual([file]);
    }, 60_000);

    it("are none whose record has ended", async () => {
      const { t, records, resend, somebodys } = await boot(dialect);
      const { file, id } = await somebodys();
      const record = (await records()).find(row => row.file === file);
      await t.nextly.update({
        collection: FORM_UPLOADS_SLUG,
        id: record!.id,
        data: { releasedAt: new Date(), _overwrite: true },
      } as never);

      expect(await resend(id)).toEqual({ "somebody@example.com": [] });
    }, 60_000);

    it("are none of another submission's for one the site's own code stores, and the site's own item as before", async () => {
      const { t, applyId, delivered, somebodys } = await boot(dialect);
      const { file } = await somebodys();
      const item = await libraryItem(t);

      for (const [email, cv, files] of [
        ["ada@example.com", file, []],
        ["eve@example.com", item, ["the site's"]],
      ] as const) {
        await t.nextly.create({
          collection: "form-submissions",
          data: {
            form: applyId,
            data: { email, cv },
            status: "new",
            submittedAt: new Date(),
          },
        });
        expect(await delivered()).toEqual({
          "team@example.com": files,
          [email]: files,
        });
      }
    }, 60_000);

    it.each(["submitForm", "nextly.forms.submit"] as const)(
      "are a visitor's own, where the site hands their answers to %s with no request",
      async way => {
        const {
          t,
          handedOver,
          upload,
          submissionOf,
          filesOn,
          delivered,
          somebodys,
        } = await boot(dialect);
        const { file } = await somebodys();
        const item = await libraryItem(t);
        const cv = await upload("apply", "cv", "cv");

        for (const [email, named, files] of [
          ["ada@example.com", cv, ["cv"]],
          ["bob@example.com", file, []],
          ["eve@example.com", item, []],
        ] as const) {
          await handedOver[way]({ email, cv: named });

          expect(await delivered()).toEqual({
            "team@example.com": files,
            [email]: files,
          });
          const { id } = await submissionOf(email);
          expect(await filesOn(id)).toEqual(named === cv ? [cv] : []);
        }
      },
      60_000
    );

    it("are also what the site's own filter adds", async () => {
      const { t, submit } = await boot(dialect);
      const item = await libraryItem(t);
      filter = emails =>
        emails.map(email => ({
          ...email,
          attachments: [...(email.attachments ?? []), { mediaId: item }],
        }));

      const { emails } = await submit("apply", { email: "ada@example.com" });

      expect(emails).toEqual({
        "team@example.com": ["the site's"],
        "ada@example.com": ["the site's"],
      });
    }, 60_000);
  }
);
