/**
 * Who may open a visitor's private file, and what happens where the site
 * cannot keep one, on every dialect.
 *
 * What separates a correct implementation from the plausible broken ones:
 * - a person who may read submissions, through a preset role, downloads the
 *   file through Nextly's checked download, which records it, and gets the
 *   bytes the visitor sent;
 * - a person whose role reads submissions but not the files, a person who
 *   reads media but not submissions, and a visitor are refused, and no
 *   staff media list names the file;
 * - the submission's files route lists the file with its download for the
 *   first, without it for the second, and refuses the third;
 * - a notification attaching the field carries the file's own bytes, read
 *   from private storage, not a media item;
 * - on a serverless host whose disk the files would go to, an upload is
 *   refused with `503`, nothing is stored, and the status route says why.
 */

// Read once, when the harness validates its environment; sessions are signed
// with it.
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { defineEmailProvider, definePlugin } from "@nextlyhq/plugin-sdk";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { runJobsPass, ServiceContainer } from "nextly";
import { createMediaHandlers } from "nextly/api/media-handlers";
import { buildClaims, signAccessToken } from "nextly/auth";
import { createDynamicHandlers } from "nextly/runtime";
import { afterEach, describe, expect, it, vi } from "vitest";

import { FORM_FILES_SLUG } from "../collections/files";
import { FORM_UPLOADS_SLUG } from "../collections/uploads";
import { FORM_SUBMISSION_TEMPLATE } from "../emails/starter-messages";
import { noteStoreOutcome } from "../handlers/visitor-file-store";
import { formBuilder } from "../plugin";

const ORIGIN = "http://localhost";
const PLUGIN = "@nextlyhq/plugin-form-builder";

/** A small PDF, told apart by its marker. */
const PDF = Buffer.from("%PDF-1.4\n%visitor-cv-bytes\n%%EOF\n", "ascii");

const FIELDS = [
  { type: "text", name: "name", label: "Name" },
  { type: "file", name: "cv", label: "CV", accept: "application/pdf" },
];

/** What the provider was asked to attach, per email. */
const sent: Array<Array<{ filename: string; content: Buffer }>> = [];

/** A provider that keeps what it was asked to send. */
const mailer = definePlugin({
  name: "@test/visitor-files-mailer",
  version: "1.0.0",
  nextly: ">=0.0.0",
  contributes: {
    emailProviders: [
      defineEmailProvider<{ apiKey: string }>({
        type: "capture-mailer",
        label: "Capture mailer",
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
          const apiKey = (input as { apiKey?: unknown }).apiKey;
          return { apiKey: typeof apiKey === "string" ? apiKey : "" };
        },
        createAdapter: () => ({
          send: async (opts: {
            attachments?: Array<{ filename: string; content: Buffer }>;
          }) => {
            sent.push(opts.attachments ?? []);
            return { success: true, messageId: `captured-${sent.length}` };
          },
        }),
      }),
    ],
  },
} as never);

/** An `audit_log` row as read back. */
interface AuditRow {
  kind: string;
  actorUserId: string | null;
  metadata: Record<string, unknown> | string | null;
}

let current: TestNextly | undefined;

afterEach(async () => {
  vi.unstubAllEnvs();
  noteStoreOutcome(true);
  sent.length = 0;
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

/** How many roles `grant` has made, numbering the next. */
let roles = 0;

async function boot(dialect: TestDialect) {
  const fb = formBuilder({
    spamProtection: { honeypot: false, recaptcha: { enabled: false } },
  });
  current = await createTestNextly({
    dialect,
    plugins: [fb.plugin, mailer],
    seedPublic: true,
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
      name: "Capture",
      type: "capture-mailer",
      fromEmail: "from@example.com",
      configuration: { apiKey: "throwaway-test-key" },
      isDefault: true,
    },
  } as never);
  // The instance's first user is its super-admin.
  await t.nextly.users.create({
    email: "owner@example.com",
    password: "Password123!",
    data: { name: "Owner", isActive: true },
  });
  const services = new ServiceContainer(t.adapter);

  const formId = String(
    (
      await t.nextly.create({
        collection: "forms",
        data: {
          name: "Apply",
          slug: "apply",
          status: "published",
          fields: FIELDS,
          notifications: [
            {
              id: "team",
              name: "Team",
              enabled: true,
              recipientType: "static",
              to: "team@example.com",
              cc: [],
              bcc: [],
              templateSlug: FORM_SUBMISSION_TEMPLATE,
              attachFields: ["cv"],
            },
          ],
        },
      })
    ).item.id
  );

  /** A person, and the session cookie they are signed in with. */
  const person = async (name: string) => {
    const created = await t.nextly.users.create({
      email: `${name}@example.com`,
      password: "Password123!",
      data: { name, isActive: true },
    });
    const userId = created.item.id;
    const token = await signAccessToken(
      buildClaims({
        userId,
        email: `${name}@example.com`,
        name,
        image: null,
        roleIds: [],
        sessionEpoch: 0,
      }),
      process.env.NEXTLY_SECRET ?? ""
    );
    return { userId, cookie: `nextly_session=${token}` };
  };

  /** Give `userId` the preset role `preset`. */
  const presetRole = async (userId: string, preset: string) => {
    const role = await services.roles.findRoleIdBySlug(preset);
    if (!role) throw new Error(`the ${preset} preset was not seeded`);
    const assigned = await services.userRoles.assignRoleToUser(
      userId,
      String(role.id)
    );
    expect(assigned.success).toBe(true);
  };

  /** Give `userId` a role holding exactly the permissions named. */
  const grant = async (userId: string, slugs: string[]) => {
    const permissions = await t.nextly.permissions.find({ limit: 1000 });
    const ids = slugs.map(slug => {
      const found = permissions.items.find(item => item.slug === slug);
      if (found === undefined) throw new Error(`${slug} is not seeded`);
      return found.id;
    });
    roles += 1;
    const role = await t.nextly.roles.create({
      data: { name: `Role ${roles}`, slug: `vf-${roles}`, permissionIds: ids },
    });
    const assigned = await services.userRoles.assignRoleToUser(
      userId,
      role.item.id
    );
    expect(assigned.success).toBe(true);
  };

  /** A request through core's handler at `/admin/api/<path>`. */
  const call = (path: string, cookie?: string, init: RequestInit = {}) => {
    const segments = path.split("/");
    const handlers = createDynamicHandlers();
    const request = new Request(`${ORIGIN}/admin/api/${path}`, {
      ...init,
      headers: {
        origin: ORIGIN,
        ...(cookie ? { cookie } : {}),
        ...(init.headers as Record<string, string> | undefined),
      },
    });
    const context = { params: Promise.resolve({ params: segments }) };
    return init.method === "POST"
      ? handlers.POST(request, context)
      : handlers.GET(request, context);
  };

  /** A visitor's upload of the PDF for the `cv` field. */
  const upload = () => {
    const body = new FormData();
    body.append("field", "cv");
    body.append(
      "file",
      new File([new Uint8Array(PDF)], "cv.pdf", { type: "application/pdf" })
    );
    return createDynamicHandlers().POST(
      new Request(`${ORIGIN}/api/forms/apply/upload`, {
        method: "POST",
        body,
      }),
      { params: Promise.resolve({ params: ["forms", "apply", "upload"] }) }
    );
  };

  /** A visitor uploads their CV and submits: the file's and submission's ids. */
  const submitWithCv = async () => {
    const uploaded = await upload();
    expect(uploaded.status).toBe(201);
    const fileId = String(
      ((await uploaded.json()) as { fileId: unknown }).fileId
    );
    const submitted = await createDynamicHandlers().POST(
      new Request(`${ORIGIN}/api/forms/apply/submit`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ data: { name: "Ada", cv: fileId } }),
      }),
      { params: Promise.resolve({ params: ["forms", "apply", "submit"] }) }
    );
    expect(submitted.status).toBe(201);
    const submissionId = String(
      ((await submitted.json()) as { submissionId: unknown }).submissionId
    );
    return { fileId, submissionId };
  };

  const downloadsOf = async (id: string) =>
    (await t.adapter.select<AuditRow>("audit_log"))
      .filter(row => row.kind === "file.downloaded")
      .filter(row => {
        const metadata =
          typeof row.metadata === "string"
            ? (JSON.parse(row.metadata) as Record<string, unknown>)
            : row.metadata;
        return metadata?.id === id;
      });

  return {
    t,
    formId,
    person,
    presetRole,
    grant,
    call,
    upload,
    submitWithCv,
    downloadsOf,
  };
}

const downloadPath = (id: string) => `files/${FORM_FILES_SLUG}/${id}/download`;

describe.each(getConfiguredTestDialects())(
  "who may open a visitor's file (%s)",
  dialect => {
    it("lets a person who reads submissions download it, recorded, and nobody else", async () => {
      const { t, person, presetRole, grant, call, submitWithCv, downloadsOf } =
        await boot(dialect);
      const { fileId } = await submitWithCv();
      const editor = await person("editor");
      await presetRole(editor.userId, "editor");
      const filesless = await person("filesless");
      await grant(filesless.userId, ["read-form-submissions"]);
      const mediaOnly = await person("media-only");
      await grant(mediaOnly.userId, ["read-media", "read-form-files"]);

      const opened = await call(downloadPath(fileId), editor.cookie);
      expect(opened.status).toBe(200);
      expect(Buffer.from(await opened.arrayBuffer()).equals(PDF)).toBe(true);
      expect(await downloadsOf(fileId)).toEqual([
        expect.objectContaining({ actorUserId: editor.userId }),
      ]);

      // Refused alike, as not found, and not recorded.
      for (const cookie of [filesless.cookie, mediaOnly.cookie]) {
        expect((await call(downloadPath(fileId), cookie)).status).toBe(404);
      }
      expect((await call(downloadPath(fileId))).status).toBe(401);
      expect(await downloadsOf(fileId)).toHaveLength(1);

      // And no staff media list names it, though it names the library's own.
      const logo = Buffer.from("%PDF-1.4\n%site-logo\n%%EOF\n", "ascii");
      await t.nextly.media.upload({
        file: {
          data: logo,
          name: "site-logo.pdf",
          mimetype: "application/pdf",
          size: logo.length,
        },
      });
      const media = await createMediaHandlers().GET(
        new Request(`${ORIGIN}/admin/api/media`, {
          headers: { cookie: mediaOnly.cookie, origin: ORIGIN },
        }),
        { params: Promise.resolve({ path: [] }) }
      );
      expect(media.status).toBe(200);
      const listed = await media.text();
      expect(listed).toContain("site-logo.pdf");
      expect(listed).not.toContain(fileId);
      expect(listed).not.toContain("cv.pdf");
    });

    it("lists a submission's files with the download each person may use", async () => {
      const { person, presetRole, grant, call, submitWithCv } =
        await boot(dialect);
      const { fileId, submissionId } = await submitWithCv();
      const editor = await person("editor");
      await presetRole(editor.userId, "editor");
      const filesless = await person("filesless");
      await grant(filesless.userId, ["read-form-submissions"]);
      const formsOnly = await person("forms-only");
      await grant(formsOnly.userId, ["read-forms"]);
      const path = `plugins/${PLUGIN}/submissions/${submissionId}/files`;

      const forEditor = await call(path, editor.cookie);
      expect(forEditor.status).toBe(200);
      expect(((await forEditor.json()) as { items: unknown[] }).items).toEqual([
        {
          id: fileId,
          field: "cv",
          filename: "cv.pdf",
          mimeType: "application/pdf",
          size: PDF.length,
          download: `/admin/api/${downloadPath(fileId)}`,
          canCopyToMedia: true,
        },
      ]);

      const forFilesless = await call(path, filesless.cookie);
      expect(forFilesless.status).toBe(200);
      expect(
        ((await forFilesless.json()) as { items: unknown[] }).items
      ).toEqual([
        expect.objectContaining({
          id: fileId,
          download: null,
          canCopyToMedia: false,
        }),
      ]);

      expect((await call(path, formsOnly.cookie)).status).toBe(403);
    });

    it("attaches the file's own bytes to a notification that attaches its field", async () => {
      const { t, submitWithCv } = await boot(dialect);
      await submitWithCv();
      await runJobsPass(
        t.adapter as never,
        t.getService("jobRegistry" as never),
        {
          now: () => new Date(Date.now() + 2 * 60 * 60_000),
        }
      );

      expect(sent).toHaveLength(1);
      expect(sent[0]).toEqual([
        expect.objectContaining({ filename: "cv.pdf" }),
      ]);
      expect(Buffer.from(sent[0]![0]!.content).equals(PDF)).toBe(true);
    });
  }
);

describe.each(getConfiguredTestDialects())(
  "visitors' files where the site cannot keep them (%s)",
  dialect => {
    it("refuses an upload on a serverless host's own disk, stores nothing, and says why", async () => {
      const { t, person, presetRole, call, upload } = await boot(dialect);
      vi.stubEnv("VERCEL", "1");

      const refused = await upload();

      expect(refused.status).toBe(503);
      expect(
        (await t.nextly.find({ collection: FORM_FILES_SLUG, limit: 10 })).items
      ).toEqual([]);
      expect(
        (await t.nextly.find({ collection: FORM_UPLOADS_SLUG, limit: 10 }))
          .items
      ).toEqual([]);

      const editor = await person("editor");
      await presetRole(editor.userId, "editor");
      const status = await call(
        `plugins/${PLUGIN}/uploads-status`,
        editor.cookie
      );
      expect(status.status).toBe(200);
      expect(await status.json()).toMatchObject({
        ok: false,
        problem: "ephemeral-disk",
        host: "Vercel",
      });

      // A lasting server's disk keeps them, and the status says so.
      vi.unstubAllEnvs();
      expect((await upload()).status).toBe(201);
      const fine = await call(
        `plugins/${PLUGIN}/uploads-status`,
        editor.cookie
      );
      expect(await fine.json()).toMatchObject({ ok: true });
    });

    it("tells only a person who may read forms or submissions", async () => {
      const { person, call } = await boot(dialect);
      const nobody = await person("nobody");
      expect(
        (await call(`plugins/${PLUGIN}/uploads-status`, nobody.cookie)).status
      ).toBe(403);
    });
  }
);
