/**
 * A plain form post's files, as the page builder's receiver hands them to
 * this plugin's provider, against a real database: each file is judged,
 * stored and recorded as the upload route does, and the submission claims
 * it; a file refused, or a submission refused, keeps nothing; a post with
 * a bot check's token missing, kept as spam, keeps no file.
 *
 * The page builder is stood in for by a plugin under its name offering its
 * `forms` service, so this plugin is tested without importing it.
 */
import { definePlugin, type PluginContext } from "@nextlyhq/plugin-sdk";
import type { FormPost, FormProvider } from "@nextlyhq/plugin-sdk/blocks";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { NextlyError } from "nextly";
import { createDynamicHandlers } from "nextly/runtime";
import { afterEach, describe, expect, it } from "vitest";

import { FORM_FILES_SLUG } from "../collections/files";
import { FORM_UPLOADS_SLUG } from "../collections/uploads";
import { FORMS_PROVIDER_ID } from "../form-provider/provider";
import { FILES_PER_FIELD } from "../handlers/visitor-upload";
import { formBuilder } from "../plugin";

/** The providers registered with the stand-in page builder, this boot. */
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

const FIELDS = [
  { type: "email", name: "email", label: "Email", required: true },
  {
    type: "file",
    name: "cv",
    label: "CV",
    accept: ".pdf,application/pdf",
    maxFileSize: 2048,
    required: true,
  },
  {
    type: "file",
    name: "papers",
    label: "Papers",
    accept: "application/pdf",
    multiple: true,
  },
];

/** A small PDF, told apart by `marker`. */
function pdf(marker: string, name = `${marker}.pdf`): File {
  return new File([`%PDF-1.4\n%${marker}\n%%EOF\n`], name, {
    type: "application/pdf",
  });
}

/** A one-pixel GIF, sent under a PDF's name and type. */
const GIF_AS_PDF = new File(
  [
    Buffer.from(
      "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
      "base64"
    ),
  ],
  "cv.pdf",
  { type: "application/pdf" }
);

/** A Windows program's opening bytes, renamed to pass as a PDF. */
const EXE_AS_PDF = new File(
  [
    Buffer.concat([
      Buffer.from("MZ", "ascii"),
      Buffer.alloc(126),
      Buffer.from("PE\0\0", "binary"),
      Buffer.alloc(256),
    ]),
  ],
  "cv.pdf",
  { type: "application/pdf" }
);

const KEYS = { siteKey: "site-key", secretKey: "secret-key" };

/** A fresh visitor address per boot, so no rate window carries over. */
let visitor = 40;

describe.each(getConfiguredTestDialects())(
  "a plain form post's files (%s)",
  dialect => {
    let current: TestNextly | undefined;
    let probe: PluginContext | undefined;
    afterEach(async () => {
      registered.length = 0;
      probe = undefined;
      await current?.destroy();
      current = undefined;
    });

    async function boot(
      options: {
        settings?: Record<string, unknown>;
        rateLimit?: { maxSubmissions: number; windowMs: number };
        turnstile?: boolean;
        fields?: unknown[];
      } = {}
    ) {
      const fb = formBuilder({
        spamProtection: {
          honeypot: false,
          recaptcha: { enabled: false },
          rateLimit: options.rateLimit ?? {
            maxSubmissions: 10,
            windowMs: 60_000,
          },
          ...(options.turnstile === true
            ? { turnstile: { enabled: false, ...KEYS } }
            : {}),
        },
      });
      current = await createTestNextly({
        dialect,
        plugins: [
          pageBuilderStandIn,
          fb.plugin,
          definePlugin({
            name: "@test/fb-post-files-probe",
            version: "1.0.0",
            nextly: ">=0.0.0",
            init: ctx => {
              probe = ctx;
            },
          }),
        ],
        seedPublic: true,
        // The visitor's address is read from `x-forwarded-for`, as behind a proxy.
        security: { trustProxy: true },
      });
      const form = await current.nextly.create({
        collection: "forms",
        data: {
          name: "Apply",
          slug: "apply",
          status: "published",
          fields: options.fields ?? FIELDS,
          settings: { honeypotEnabled: false, ...options.settings },
        },
      });
      const provider = registered.find(each => each.id === FORMS_PROVIDER_ID);
      if (provider === undefined) throw new Error("no provider registered");
      const ip = `203.0.113.${visitor++}`;
      const t = current;

      /** A post as the receiver hands one: answers, files and the request. */
      const send = (
        answers: Record<string, string>,
        files: Record<string, File[]>
      ) => {
        const post: FormPost = {
          answers: new Map(
            Object.entries(answers).map(([name, value]) => [name, [value]])
          ),
          files: new Map(Object.entries(files)),
          request: new Request(
            "http://localhost/admin/api/plugins/x/forms/send",
            { method: "POST", headers: { "x-forwarded-for": ip } }
          ),
        };
        return provider.accept(String(form.item.id), post);
      };
      const submissions = async () =>
        (await t.nextly.find({ collection: "form-submissions", limit: 100 }))
          .items as {
          id: string;
          status: string;
          data: Record<string, unknown>;
        }[];
      const uploads = async () =>
        (await t.nextly.find({ collection: FORM_UPLOADS_SLUG, limit: 100 }))
          .items as unknown as {
          file: string;
          field: string;
          submission?: string | null;
        }[];
      // Visitors' files are private files; the media library holds none.
      const fileExists = async (id: string) => {
        try {
          await t.nextly.findByID({ collection: FORM_FILES_SLUG, id });
          return true;
        } catch (error) {
          if (NextlyError.isNotFound(error)) return false;
          throw error;
        }
      };
      const fileCount = async () => {
        const media = await probe!.services.media.listMedia({ limit: 100 }, {});
        expect(media.data).toHaveLength(0);
        return (
          await t.nextly.find({ collection: FORM_FILES_SLUG, limit: 100 })
        ).items.length;
      };
      /**
       * A file uploaded as a page's script uploads one when it is picked:
       * through the form's upload route, from the same visitor. Its id.
       */
      const upload = async (field: string, file: File) => {
        const body = new FormData();
        body.append("field", field);
        body.append("file", file);
        const res = await createDynamicHandlers().POST(
          new Request("http://localhost/api/forms/apply/upload", {
            method: "POST",
            body,
            headers: { "x-forwarded-for": ip },
          }),
          { params: Promise.resolve({ params: ["forms", "apply", "upload"] }) }
        );
        expect(res.status).toBe(201);
        return String(((await res.json()) as { fileId: unknown }).fileId);
      };
      /** A post naming uploaded files' ids in their fields, sending no bytes. */
      const sendIds = (answers: Record<string, string[]>) =>
        provider.accept(String(form.item.id), {
          answers: new Map(Object.entries(answers)),
          files: new Map(),
          request: new Request(
            "http://localhost/admin/api/plugins/x/forms/send",
            { method: "POST", headers: { "x-forwarded-for": ip } }
          ),
        });
      return {
        send,
        sendIds,
        upload,
        submissions,
        uploads,
        fileExists,
        fileCount,
      };
    }

    it("stores each file, records it, and the submission claims it", async () => {
      const { send, submissions, uploads, fileExists } = await boot();
      const result = await send(
        { email: "ada@example.com" },
        { cv: [pdf("cv")], papers: [pdf("one"), pdf("two")] }
      );
      expect(result).toEqual({ kind: "sent" });

      const [submission] = await submissions();
      const cv = submission?.data.cv;
      const papers = submission?.data.papers;
      expect(typeof cv).toBe("string");
      expect(Array.isArray(papers) ? papers : []).toHaveLength(2);
      const ids = [cv, ...(papers as string[])] as string[];
      for (const id of ids) expect(await fileExists(id)).toBe(true);
      const recorded = await uploads();
      expect(recorded.map(row => row.file).sort()).toEqual([...ids].sort());
      for (const row of recorded) {
        expect(row.submission).toBe(submission?.id);
      }
    });

    it("takes the files a page's script uploaded as they were picked, every one named", async () => {
      const { sendIds, upload, submissions, uploads } = await boot();
      const cv = await upload("cv", pdf("cv"));
      const one = await upload("papers", pdf("one"));
      const two = await upload("papers", pdf("two"));

      const result = await sendIds({
        email: ["ada@example.com"],
        cv: [cv],
        papers: [one, two],
      });
      expect(result).toEqual({ kind: "sent" });

      const [submission] = await submissions();
      expect(submission?.data.cv).toBe(cv);
      expect(submission?.data.papers).toEqual([one, two]);
      const recorded = await uploads();
      expect(recorded.map(row => row.file).sort()).toEqual(
        [cv, one, two].sort()
      );
      for (const row of recorded) {
        expect(row.submission).toBe(submission?.id);
      }
    });

    it("refuses a file larger than its field takes, keeping nothing", async () => {
      const { send, submissions, uploads, fileCount } = await boot();
      const large = new File(
        [`%PDF-1.4\n${"x".repeat(4096)}\n%%EOF\n`],
        "big.pdf",
        { type: "application/pdf" }
      );
      const result = await send({ email: "a@b.co" }, { cv: [large] });

      // Refused for its size, not as a file left out.
      expect(result).toMatchObject({
        kind: "invalid",
        issues: [{ field: "cv", message: expect.stringMatching(/too large/) }],
      });
      expect(await submissions()).toEqual([]);
      expect(await uploads()).toEqual([]);
      expect(await fileCount()).toBe(0);
    });

    it("refuses a file whose contents are not the type it claims, keeping nothing", async () => {
      const { send, submissions, uploads, fileCount } = await boot();
      const result = await send({ email: "a@b.co" }, { cv: [GIF_AS_PDF] });

      // Refused as a file, not as a file left out.
      expect(result).toMatchObject({
        kind: "invalid",
        issues: [
          { field: "cv", message: expect.stringMatching(/not accepted/) },
        ],
      });
      expect(await submissions()).toEqual([]);
      expect(await uploads()).toEqual([]);
      expect(await fileCount()).toBe(0);
    });

    it("refuses a program renamed to pass as a PDF, keeping nothing", async () => {
      const { send, submissions, uploads, fileCount } = await boot();
      const result = await send({ email: "a@b.co" }, { cv: [EXE_AS_PDF] });

      expect(result).toMatchObject({
        kind: "invalid",
        issues: [
          { field: "cv", message: expect.stringMatching(/not accepted/) },
        ],
      });
      expect(await submissions()).toEqual([]);
      expect(await uploads()).toEqual([]);
      expect(await fileCount()).toBe(0);
    });

    it("keeps no file for a field a condition hides, and lets the post through", async () => {
      // A portfolio is asked only of designers.
      const fields = [
        ...FIELDS,
        {
          type: "select",
          name: "role",
          label: "Role",
          options: [
            { label: "Designer", value: "designer" },
            { label: "Writer", value: "writer" },
          ],
        },
        {
          type: "file",
          name: "portfolio",
          label: "Portfolio",
          accept: ".pdf,application/pdf",
          conditionalLogic: {
            enabled: true,
            action: "show",
            operator: "AND",
            conditions: [
              { field: "role", comparison: "equals", value: "designer" },
            ],
          },
        },
      ];
      const { send, submissions, uploads, fileCount } = await boot({
        fields,
      });
      // A writer was never shown the portfolio: a file left in it, even one
      // it would refuse, neither refuses the post nor is kept.
      const writer = await send(
        { email: "a@b.co", role: "writer" },
        { cv: [pdf("cv")], portfolio: [GIF_AS_PDF] }
      );
      expect(writer).toEqual({ kind: "sent" });
      const [stored] = await submissions();
      expect(stored?.data).not.toHaveProperty("portfolio");
      expect((await uploads()).map(row => row.field)).toEqual(["cv"]);
      expect(await fileCount()).toBe(1);

      // Control: a designer was shown it, so the same file is judged.
      const designer = await send(
        { email: "a@b.co", role: "designer" },
        { cv: [pdf("cv2")], portfolio: [GIF_AS_PDF] }
      );
      expect(designer).toMatchObject({
        kind: "invalid",
        issues: [{ field: "portfolio" }],
      });
    });

    it("refuses more files than a field takes, before keeping any", async () => {
      const { send, uploads, fileCount } = await boot();
      const one = await send({ email: "a@b.co" }, { cv: [pdf("a"), pdf("b")] });
      const many = await send(
        { email: "a@b.co" },
        {
          cv: [pdf("cv")],
          papers: Array.from({ length: FILES_PER_FIELD + 1 }, (_, n) =>
            pdf(`p${n}`)
          ),
        }
      );

      expect(one).toMatchObject({
        kind: "invalid",
        issues: [{ field: "cv", message: "Choose one file." }],
      });
      expect(many).toMatchObject({
        kind: "invalid",
        issues: [
          {
            field: "papers",
            message: `Choose no more than ${FILES_PER_FIELD} files.`,
          },
        ],
      });
      expect(await uploads()).toEqual([]);
      expect(await fileCount()).toBe(0);
    });

    it("refuses a required file left out, as the JSON address does", async () => {
      const { send, submissions } = await boot();
      const result = await send({ email: "a@b.co" }, {});

      expect(result).toMatchObject({
        kind: "invalid",
        issues: [expect.objectContaining({ field: "cv" })],
      });
      expect(await submissions()).toEqual([]);
    });

    it("takes back the files of a submission refused for another answer", async () => {
      const { send, submissions, uploads, fileCount } = await boot();
      const result = await send({ email: "not-an-email" }, { cv: [pdf("cv")] });

      expect(result.kind).toBe("invalid");
      expect(await submissions()).toEqual([]);
      expect(await uploads()).toEqual([]);
      expect(await fileCount()).toBe(0);
      // Control: the same file with a good answer is kept, so the refusal
      // above took back a file that was stored, not one never reached.
      expect(await send({ email: "a@b.co" }, { cv: [pdf("cv")] })).toEqual({
        kind: "sent",
      });
      expect(await fileCount()).toBe(1);
    });

    it("takes back the file of a post the submission limit turned away", async () => {
      // One submission a minute: the second is answered as sent, to hide
      // the limit, and stores nothing, so its file must not stay either.
      const { send, submissions, uploads, fileCount } = await boot({
        rateLimit: { maxSubmissions: 1, windowMs: 60_000 },
      });
      expect(await send({ email: "a@b.co" }, { cv: [pdf("one")] })).toEqual({
        kind: "sent",
      });
      expect(await send({ email: "a@b.co" }, { cv: [pdf("two")] })).toEqual({
        kind: "sent",
      });

      const [stored] = await submissions();
      expect(await submissions()).toHaveLength(1);
      // Only the stored submission's file is kept.
      expect(await fileCount()).toBe(1);
      expect((await uploads()).map(row => row.submission)).toEqual([
        stored?.id,
      ]);
    });

    it("counts each file against the visitor's upload limit", async () => {
      // One submission a minute allows five uploads: the sixth file fails
      // the send, and the five kept for it are taken back.
      const { send, uploads, fileCount } = await boot({
        rateLimit: { maxSubmissions: 1, windowMs: 60_000 },
      });
      const result = await send(
        { email: "a@b.co" },
        {
          cv: [pdf("cv")],
          papers: Array.from({ length: FILES_PER_FIELD }, (_, n) =>
            pdf(`p${n}`)
          ),
        }
      );

      expect(result).toEqual({ kind: "failed" });
      expect(await uploads()).toEqual([]);
      expect(await fileCount()).toBe(0);
    });

    it("keeps no file for a post whose bot check sent no token, kept as spam", async () => {
      const { send, submissions, uploads, fileCount } = await boot({
        turnstile: true,
        settings: { botCheck: "turnstile" },
      });
      const result = await send({ email: "a@b.co" }, { cv: [pdf("cv")] });

      // Answered as any spam is: a success, so a bot learns nothing.
      expect(result.kind).toBe("sent");
      const rows = await submissions();
      expect(rows.map(row => row.status)).toEqual(["spam"]);
      expect(await uploads()).toEqual([]);
      expect(await fileCount()).toBe(0);
    });
  }
);
